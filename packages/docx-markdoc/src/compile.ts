import JSZip from 'jszip';
import {
  DocxDocument,
  DocxZip,
  OOXML,
  W,
  RevisionFidelityViolation,
  addTrackedRangeComments,
  assertRevisionFidelity,
  buildParagraphIndex,
  classifyFieldInstruction,
  contentFingerprintMatches,
  findParagraphByBookmarkId,
  getParagraphBookmarkId,
  getParagraphRuns,
  getParagraphText,
  parseXml,
  readRevisionFidelityParts,
  relationshipPartPath,
  runContentVisibleText,
  serializeXml,
  collectRunInHeadingIds,
  validateStructuralInsertions,
  type StructuralDiagnostic,
  type ReplacementPart,
} from '@usejunior/docx-core';
import { createRevisionContainer, createRevisionContext, inferStartingRevisionIdState, type RevisionContext } from '@usejunior/docx-core/revisions';
import {
  compareFormattingFidelity,
  type FormattingFidelityReport,
} from '@usejunior/docx-compare';
import {
  compareWithRevisionAttribution,
  type RevisionAttribution,
  type RevisionAttributionOptions,
  type RevisionAttributionResult,
} from '@usejunior/docx-compare/markdoc';
import { DocxMarkdocError } from './errors.js';
import { sha256 } from './hash.js';
import {
  contentControlDetail,
  contentControlLabel,
  controlForRun,
  hasContentControl,
  paragraphContentControls,
  type InlineContentControl,
} from './content-controls.js';
import { documentBookmarkTargets, paragraphCrossReferences, sameReference, unsupportedCrossReferenceError, type BookmarkTarget } from './xref.js';
import { admittedStoryParagraphs, projectedStoryParagraphs, selectedStories, type SelectedStory } from './story-inventory.js';
import { requireMarkdoc } from './markdoc.js';
import { applyTableColumn, assertTableColumnConflicts } from './table-column-operations.js';
import { assessDraftCompleteness } from './completeness.js';
import { projectAnnotations, type AnnotationProjectionResult } from './presentation.js';
import { verifyRevisionPreservation, type RevisionSnapshot } from './revision-preservation.js';
import type {
  CrossReferenceSpan,
  SourceParagraph,
  CompileResult,
  CompileOptions,
  EditOperation,
  FormattingProjectionDiagnostic,
  FormattingProjectionReport,
  InsertOperation,
  MarkdocEditIR,
  RetainedFormat,
  RetainedFormatSpan,
  RetainedFormattingReport,
  RunFormat,
  RunFormatSpan,
  TableRowOperation,
  TableOperation,
  TableTopologyReport,
  StoryProjectionReport,
  ValidationIssue,
  VerificationCertificate,
} from './types.js';
import { indexSourceEdits } from './source-edits.js';

const FORMATTING_DIAGNOSTIC_LIMIT = 8;

const CONTROL_WRAPPERS = ['ins', 'del', 'moveFrom', 'moveTo'];

/** An inline content control, the anchored paragraph that holds it, and whether a revision inserts or deletes it. */
type InlineControlEntry = { element: Element; paragraphId?: string; inserted: boolean; deleted: boolean };

/**
 * Every inline content control in a parsed main document part, in document
 * order: a paragraph's `w:sdt` child, or one a revision wraps (a control in a
 * deleted table row sits inside the row paragraph's `w:del`, and one in a
 * row the comparison replaces appears twice, deleted and inserted).
 */
function inlineContentControlEntries(document: Document): InlineControlEntry[] {
  const entries: InlineControlEntry[] = [];
  for (const sdt of Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'sdt')) as Element[]) {
    let parent = sdt.parentNode as Element | null;
    let inserted = false;
    let deleted = false;
    while (parent?.namespaceURI === OOXML.W_NS && CONTROL_WRAPPERS.includes(parent.localName)) {
      inserted ||= parent.localName === 'ins' || parent.localName === 'moveTo';
      deleted ||= parent.localName === 'del' || parent.localName === 'moveFrom';
      parent = parent.parentNode as Element | null;
    }
    if (parent?.namespaceURI !== OOXML.W_NS || parent.localName !== W.p) continue;
    entries.push({ element: sdt, paragraphId: getParagraphBookmarkId(parent) ?? undefined, inserted, deleted });
  }
  return entries;
}

const CONTROL_REVISION_ELEMENTS = ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange', 'numberingChange'];

/** What a control says and which revisions it carries: two controls that agree on this differ only in markup. */
function controlTextAndRevisions(sdt: Element): string {
  // Adjacent text of one kind merges, so splitting a run or dropping an empty one changes nothing here.
  const parts: string[] = [];
  for (const element of Array.from(sdt.getElementsByTagNameNS(OOXML.W_NS, '*')) as Element[]) {
    if (element.localName === 't' || element.localName === 'delText') {
      const text = element.textContent ?? '';
      if (!text) continue;
      const kind = `${element.localName}:`;
      const last = parts.length - 1;
      if (last >= 0 && parts[last]!.startsWith(kind)) parts[last] += text;
      else parts.push(kind + text);
    } else if (CONTROL_REVISION_ELEMENTS.includes(element.localName)) parts.push(`<${element.localName}>`);
  }
  return JSON.stringify(parts);
}

/** A control's text, live or deleted. */
function controlText(sdt: Element): string {
  return (Array.from(sdt.getElementsByTagNameNS(OOXML.W_NS, '*')) as Element[])
    .filter((element) => element.localName === 't' || element.localName === 'delText')
    .map((element) => element.textContent ?? '')
    .join('');
}

function controlProperties(sdt: Element): string {
  const properties = (Array.from(sdt.childNodes) as Node[]).find((node) => node.nodeType === 1 && (node as Element).localName === 'sdtPr');
  return properties ? (properties as Element).toString() : '';
}

/**
 * Compile never adds or changes an inline content control, and removes one
 * only with the table row that holds it (`delete-table-row`; deleting the
 * paragraph is refused). So the clean document holds, byte for byte and in
 * order, every source control whose paragraph it keeps. In the tracked
 * document, the controls of the accept-all view (live and inserted) are those
 * same controls byte for byte, and the controls of the reject-all view (live
 * and deleted) are every source control: a live one byte for byte, a deleted
 * one with its source properties and text. A row the comparison replaces
 * (as it does for a new table column) shows each of its controls twice,
 * deleted and inserted, and satisfies both.
 *
 * Comparison, used for a new table column, rebuilds every paragraph, and in doing so it can
 * rewrite a control's markup without changing what it says (it drops an
 * empty `w:t`, for example), even in a paragraph compile never edited. Where
 * a live or inserted tracked control holds the same text and revisions as
 * the source control it stands for, the source control's XML is put back
 * before the check. Any other difference fails with
 * `CONTENT_CONTROL_PROJECTION_FAILED`.
 *
 * Checked before annotations are projected (a comment may anchor inside a
 * control). Returns the tracked package, restored where needed.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.31
 * @see https://github.com/UseJunior/safe-docx/issues/1748
 */
async function projectContentControls(source: Buffer, clean: Buffer, tracked: Buffer): Promise<Buffer> {
  const [sourceXml, cleanXml] = await Promise.all([source, clean].map(async (buffer) => (await DocxZip.load(buffer)).readTextOrNull('word/document.xml')));
  const trackedZip = await DocxZip.load(tracked);
  const trackedXml = await trackedZip.readTextOrNull('word/document.xml');
  if (!sourceXml || !cleanXml || !trackedXml) return tracked;
  const expected = inlineContentControlEntries(parseXml(sourceXml));
  const cleanDocument = parseXml(cleanXml);
  const trackedDocument = parseXml(trackedXml);
  const trackedEntries = inlineContentControlEntries(trackedDocument);
  if (expected.length === 0 && inlineContentControlEntries(cleanDocument).length === 0 && trackedEntries.length === 0) return tracked;

  const keptParagraphs = new Set(
    (Array.from(cleanDocument.getElementsByTagNameNS(OOXML.W_NS, W.p)) as Element[])
      .map((paragraph) => getParagraphBookmarkId(paragraph))
      .filter((id): id is string => Boolean(id)),
  );
  const kept = expected.filter((entry) => entry.paragraphId === undefined || keptParagraphs.has(entry.paragraphId));
  const fail = (projection: 'clean' | 'tracked' | 'tracked-reject', index: number, actual: number, expectedCount: number): never => {
    const view = projection === 'clean' ? 'clean document' : projection === 'tracked' ? 'tracked document (accept all)' : 'tracked document (reject all)';
    throw new DocxMarkdocError(
      'CONTENT_CONTROL_PROJECTION_FAILED',
      `The ${view} does not keep the source's inline content controls (control ${index + 1} of ${expectedCount}): `
        + (projection === 'tracked-reject'
          ? 'a deleted control must carry its source properties and text, and with a new table column the comparison may have matched a deleted row to another row holding the same text.'
          : 'each must match its source control byte for byte.'),
      { projection, controlIndex: index, sourceControls: expectedCount, outputControls: actual },
    );
  };
  const firstMismatch = (actual: Element[], wanted: InlineControlEntry[]) => (actual.length === wanted.length
    ? actual.findIndex((element, index) => element.toString() !== wanted[index]!.element.toString())
    : Math.min(actual.length, wanted.length));

  const cleanControls = inlineContentControlEntries(cleanDocument).map((entry) => entry.element);
  const cleanIndex = firstMismatch(cleanControls, kept);
  if (cleanIndex >= 0) fail('clean', cleanIndex, cleanControls.length, kept.length);

  // Comparison, used for a new table column, may move a paragraph's anchor bookmark out of the paragraph, so tracked
  // controls are sorted into the two views by the revisions around them, not by their paragraph.
  const accepted = trackedEntries.filter((entry) => !entry.deleted);
  const rejected = trackedEntries.filter((entry) => !entry.inserted);
  let restored = false;
  if (accepted.length === kept.length) {
    accepted.forEach((entry, index) => {
      const original = kept[index]!.element;
      if (entry.element.toString() === original.toString() || controlTextAndRevisions(entry.element) !== controlTextAndRevisions(original)) return;
      const replacement = trackedDocument.importNode(original, true) as Element;
      entry.element.parentNode!.replaceChild(replacement, entry.element);
      entry.element = replacement;
      restored = true;
    });
  }
  const acceptIndex = firstMismatch(accepted.map((entry) => entry.element), kept);
  if (acceptIndex >= 0) fail('tracked', acceptIndex, accepted.length, kept.length);
  if (rejected.length !== expected.length) fail('tracked-reject', Math.min(rejected.length, expected.length), rejected.length, expected.length);
  rejected.forEach((entry, index) => {
    const original = expected[index]!.element;
    if (!entry.deleted) {
      if (entry.element.toString() !== original.toString()) fail('tracked-reject', index, rejected.length, expected.length);
      return;
    }
    const hasLiveText = (Array.from(entry.element.getElementsByTagNameNS(OOXML.W_NS, 't')) as Element[]).some((text) => Boolean(text.textContent));
    if (hasLiveText || controlProperties(entry.element) !== controlProperties(original) || controlText(entry.element) !== controlText(original)) {
      fail('tracked-reject', index, rejected.length, expected.length);
    }
  });

  if (!restored) return tracked;
  trackedZip.writeText('word/document.xml', serializeXml(trackedDocument));
  return trackedZip.toBuffer();
}

async function documentXml(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new DocxMarkdocError('VERIFICATION_FAILED', 'DOCX has no word/document.xml for formatting verification.');
  // Projection materialization can leave an empty direct rPr container in a
  // paragraph property block. It carries no formatting semantics but the
  // public comparator correctly treats a non-empty rPr as material; erase
  // only the syntactically empty form before handing XML to that comparator.
  const document = parseXml(xml);
  for (const localName of ['commentRangeStart', 'commentRangeEnd']) {
    for (const marker of Array.from(document.getElementsByTagNameNS('*', localName))) {
      marker.parentNode?.removeChild(marker);
    }
  }
  for (const reference of Array.from(document.getElementsByTagNameNS('*', 'commentReference'))) {
    const run = reference.parentNode;
    if (run?.nodeType === 1 && (run as Element).localName === 'r') run.parentNode?.removeChild(run);
  }
  return serializeXml(document).replace(/<w:rPr\s*\/>|<w:rPr\s*>\s*<\/w:rPr>/gu, '');
}

function emittedRevisionGrouping(xml: string): { coalescedSpaceTokens: number; groupedChains: number } {
  const document = parseXml(xml);
  const tokens = (text: string): string[] => text.match(/\s+|[\p{L}\p{N}\p{M}_]+|[^\s\p{L}\p{N}\p{M}_]/gu) ?? [];
  const wrapperText = (wrapper: Element, deletion: boolean): string => {
    const names = deletion ? ['delText', 't'] : ['t'];
    return names.flatMap((name) => Array.from(wrapper.getElementsByTagNameNS('*', name)))
      .map((node) => node.textContent ?? '').join('');
  };
  let coalescedSpaceTokens = 0;
  let groupedChains = 0;
  for (const paragraph of Array.from(document.getElementsByTagNameNS('*', 'p'))) {
    const children = Array.from(paragraph.childNodes).filter((node): node is Element => node.nodeType === 1);
    for (let index = 0; index < children.length;) {
      if (children[index]!.localName !== 'del' || wrapperText(children[index]!, true) === '') { index += 1; continue; }
      const deleted: string[] = [];
      while (index < children.length && children[index]!.localName === 'del') {
        const text = wrapperText(children[index]!, true);
        if (text) deleted.push(text);
        index += 1;
      }
      while (index < children.length && (children[index]!.textContent ?? '') === '') index += 1;
      const inserted: string[] = [];
      while (index < children.length && children[index]!.localName === 'ins') {
        const text = wrapperText(children[index]!, false);
        if (text) inserted.push(text);
        index += 1;
      }
      if (deleted.length === 0 || inserted.length === 0) continue;
      const left = tokens(deleted.join('')).slice(1, -1).filter((token) => /^ +$/u.test(token));
      const right = tokens(inserted.join('')).slice(1, -1).filter((token) => /^ +$/u.test(token));
      const rightCounts = new Map<string, number>();
      right.forEach((token) => rightCounts.set(token, (rightCounts.get(token) ?? 0) + 1));
      let count = 0;
      for (const token of new Set(left)) {
        count += Math.min(left.filter((candidate) => candidate === token).length, rightCounts.get(token) ?? 0);
      }
      if (count > 0) { groupedChains += 1; coalescedSpaceTokens += count; }
    }
  }
  return { coalescedSpaceTokens, groupedChains };
}

function formattingDiagnostic(report: FormattingFidelityReport): FormattingProjectionDiagnostic {
  return {
    score: report.score,
    unalignedExpectedParagraphs: report.unalignedExpectedParagraphs,
    unalignedActualParagraphs: report.unalignedActualParagraphs,
    divergenceCount: report.divergences.length,
    divergences: report.divergences.slice(0, FORMATTING_DIAGNOSTIC_LIMIT).map((divergence) => ({
      scope: divergence.scope,
      property: divergence.property,
      kind: divergence.kind,
      expectedValue: divergence.expectedValue,
      actualValue: divergence.actualValue,
      paragraphIndex: divergence.paragraphIndex,
      textSample: divergence.textSample,
    })),
  };
}

function formattingEquivalent(report: FormattingFidelityReport): boolean {
  return report.score === 1
    && report.unalignedExpectedParagraphs === 0
    && report.unalignedActualParagraphs === 0
    && report.divergences.length === 0;
}

/**
 * Check the two projections that make up Markdoc replay certification.
 *
 * Source is intentionally compared only with reject-all and clean only with
 * accept-all: source ↔ clean contains authored edits and is not an invariant.
 */
export async function verifyFormattingProjections(
  source: Buffer,
  clean: Buffer,
  tracked: Buffer,
  sourceContainsRevisions = false,
): Promise<{
  rejectAllFormattingEqualsSource: boolean;
  acceptAllFormattingEqualsClean: boolean;
  formattingProjections: FormattingProjectionReport;
}> {
  let projectedSource = source;
  let projectedClean = clean;
  if (sourceContainsRevisions) {
    const rejectedSource = await DocxDocument.load(source);
    const acceptedClean = await DocxDocument.load(clean);
    await Promise.all([rejectedSource.rejectChanges(), acceptedClean.acceptChanges()]);
    [projectedSource, projectedClean] = await Promise.all([
      rejectedSource.toBuffer({ cleanBookmarks: false }).then((result) => result.buffer),
      acceptedClean.toBuffer({ cleanBookmarks: false }).then((result) => result.buffer),
    ]);
  }
  const [sourceXml, cleanXml] = await Promise.all([documentXml(projectedSource), documentXml(projectedClean)]);
  const accepted = await DocxDocument.load(tracked);
  const rejected = await DocxDocument.load(tracked);
  await Promise.all([accepted.acceptChanges(), rejected.rejectChanges()]);
  const [acceptedXml, rejectedXml] = await Promise.all([
    documentXml((await accepted.toBuffer({ cleanBookmarks: false })).buffer),
    documentXml((await rejected.toBuffer({ cleanBookmarks: false })).buffer),
  ]);
  const sourceRejectAll = compareFormattingFidelity(sourceXml, rejectedXml);
  const cleanAcceptAll = compareFormattingFidelity(cleanXml, acceptedXml);
  return {
    rejectAllFormattingEqualsSource: formattingEquivalent(sourceRejectAll),
    acceptAllFormattingEqualsClean: formattingEquivalent(cleanAcceptAll),
    formattingProjections: {
      sourceRejectAll: formattingDiagnostic(sourceRejectAll),
      cleanAcceptAll: formattingDiagnostic(cleanAcceptAll),
    },
  };
}

export function projectionChecksPassed(checks: Pick<
  VerificationCertificate,
  | 'sourceSha256Matches'
  | 'scaffoldComplete'
  | 'paragraphFingerprintsMatch'
  | 'operationsAppliedExactlyOnce'
  | 'rejectAllEqualsSource'
  | 'acceptAllEqualsClean'
  | 'rejectAllFormattingEqualsSource'
  | 'acceptAllFormattingEqualsClean'
  | 'unchangedPackagePartsPreserved'
  | 'existingRevisionsPreserved'
  | 'retainedFormatting'
  | 'tableTopology'
  | 'storyProjections'
>): boolean {
  return checks.sourceSha256Matches
    && checks.scaffoldComplete
    && checks.paragraphFingerprintsMatch
    && checks.operationsAppliedExactlyOnce
    && checks.rejectAllEqualsSource
    && checks.acceptAllEqualsClean
    && checks.rejectAllFormattingEqualsSource
    && checks.acceptAllFormattingEqualsClean
    && checks.unchangedPackagePartsPreserved
    && checks.existingRevisionsPreserved
    && (checks.retainedFormatting?.passed ?? true)
    && (checks.tableTopology?.passed ?? true)
    && (checks.storyProjections?.every((story) => story.passed) ?? true);
}

function directElementChildren(parent: Element, localName?: string): Element[] {
  return Array.from(parent.childNodes).filter((child): child is Element =>
    child.nodeType === 1 && (localName === undefined || (child as Element).localName === localName));
}

type NormalizedTable = {
  gridWidths: string[];
  rows: Array<{
    height?: [string, string];
    header?: string;
    cells: Array<{
      width?: [string, string];
      gridSpan?: string;
      vMerge?: string;
      paragraphs: string[];
    }>;
  }>;
};

async function normalizedTableTopology(buffer: Buffer): Promise<NormalizedTable[]> {
  const xml = parseXml(await documentXml(buffer));
  const body = Array.from(xml.getElementsByTagNameNS('*', 'body'))[0];
  if (!body) return [];
  const attr = (element: Element | undefined, name: string): string | undefined =>
    element?.getAttribute(`w:${name}`) || element?.getAttribute(name) || undefined;
  return directElementChildren(body, 'tbl').map((table) => {
    const grid = directElementChildren(table, 'tblGrid')[0];
    const gridWidths = grid ? directElementChildren(grid, 'gridCol').map((column) => attr(column, 'w') ?? '') : [];
    const rows = directElementChildren(table, 'tr').map((row) => {
      const trPr = directElementChildren(row, 'trPr')[0];
      const height = trPr && directElementChildren(trPr, 'trHeight')[0];
      const header = trPr && directElementChildren(trPr, 'tblHeader')[0];
      return {
        height: height ? [attr(height, 'val') ?? '', attr(height, 'hRule') ?? ''] as [string, string] : undefined,
        header: header ? (attr(header, 'val') ?? 'true') : undefined,
        cells: directElementChildren(row, 'tc').map((cell) => {
        const tcPr = directElementChildren(cell, 'tcPr')[0];
        const width = tcPr && directElementChildren(tcPr, 'tcW')[0];
        const span = tcPr && directElementChildren(tcPr, 'gridSpan')[0];
        const merge = tcPr && directElementChildren(tcPr, 'vMerge')[0];
        return {
          width: width ? [attr(width, 'w') ?? '', attr(width, 'type') ?? ''] as [string, string] : undefined,
          gridSpan: attr(span, 'val'),
          vMerge: merge ? (attr(merge, 'val') ?? 'continue') : undefined,
          paragraphs: directElementChildren(cell, 'p').map((paragraph) =>
            Array.from(paragraph.getElementsByTagNameNS('*', 't')).map((text) => text.textContent ?? '').join('')),
        };
        }),
      };
    });
    return { gridWidths, rows };
  });
}

function topologyDiagnostics(
  projection: 'source-reject' | 'clean-accept',
  expected: NormalizedTable[],
  actual: NormalizedTable[],
): TableTopologyReport['diagnostics'] {
  const length = Math.max(expected.length, actual.length);
  for (let tableIndex = 0; tableIndex < length; tableIndex += 1) {
    const expectedTable = expected[tableIndex];
    const actualTable = actual[tableIndex];
    if (!expectedTable || !actualTable) return [{ projection, tableIndex, expected: JSON.stringify(expectedTable), actual: JSON.stringify(actualTable) }];
    if (JSON.stringify(expectedTable.gridWidths) !== JSON.stringify(actualTable.gridWidths)) {
      return [{ projection, tableIndex, expected: JSON.stringify(expectedTable.gridWidths), actual: JSON.stringify(actualTable.gridWidths) }];
    }
    const rowLength = Math.max(expectedTable.rows.length, actualTable.rows.length);
    for (let rowIndex = 0; rowIndex < rowLength; rowIndex += 1) {
      const expectedRow = expectedTable.rows[rowIndex];
      const actualRow = actualTable.rows[rowIndex];
      if (!expectedRow || !actualRow) return [{ projection, tableIndex, rowIndex, expected: JSON.stringify(expectedRow), actual: JSON.stringify(actualRow) }];
      if (JSON.stringify([expectedRow.height, expectedRow.header]) !== JSON.stringify([actualRow.height, actualRow.header])) {
        return [{ projection, tableIndex, rowIndex, expected: JSON.stringify([expectedRow.height, expectedRow.header]), actual: JSON.stringify([actualRow.height, actualRow.header]) }];
      }
      const cellLength = Math.max(expectedRow.cells.length, actualRow.cells.length);
      for (let cellIndex = 0; cellIndex < cellLength; cellIndex += 1) {
        const expectedCell = expectedRow.cells[cellIndex];
        const actualCell = actualRow.cells[cellIndex];
        if (JSON.stringify(expectedCell) !== JSON.stringify(actualCell)) {
          return [{ projection, tableIndex, rowIndex, cellIndex, expected: JSON.stringify(expectedCell), actual: JSON.stringify(actualCell) }];
        }
      }
    }
  }
  return [];
}

/**
 * Revision containers and range markers whose serialized XML must survive an
 * annotation-only projection unchanged. The set is deliberately the one that
 * docx-core accept/reject resolves — `w:ins`/`w:del`, the move family, and the
 * six property-change kinds — plus `w:tblGridChange`. `w:numberingChange`,
 * `w:cellIns`/`w:cellDel`/`w:cellMerge`, and the `w:customXml*Range*` markers
 * are outside the set: they are neither preservation-checked nor treated as
 * existing revisions when gating operative edits.
 *
 * Limitation: the non-greedy body match ends at the first closing tag of the
 * same name, so a container nested inside another container of the same kind
 * truncates the outer capture. That topology is schema-valid but rare in Word
 * output, and the truncation is symmetric across source and projection.
 */
const REVISION_ELEMENT_PATTERN = /<w:(ins|del|moveFrom|moveTo|moveFromRangeStart|moveFromRangeEnd|moveToRangeStart|moveToRangeEnd|rPrChange|pPrChange|tblPrChange|tblGridChange|trPrChange|tcPrChange|sectPrChange)\b(?:[^>]*\/>|[\s\S]*?<\/w:\1>)/gu;

/**
 * Capture exact revision elements together with their WordprocessingML story.
 * This intentionally retains serialized IDs, authors, dates, content, and
 * wrapper structure rather than reducing revisions to visible text.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @see https://github.com/UseJunior/safe-docx/issues/949
 */
async function revisionSnapshot(buffer: Buffer): Promise<RevisionSnapshot> {
  const zip = await JSZip.loadAsync(buffer);
  const snapshot: RevisionSnapshot = [];
  const parts = Object.keys(zip.files)
    .filter((name) => /^word\/(?:document|footnotes|endnotes|comments|header\d+|footer\d+)\.xml$/u.test(name))
    .sort();
  for (const part of parts) {
    const xml = await zip.file(part)?.async('string');
    if (!xml) continue;
    for (const match of xml.matchAll(REVISION_ELEMENT_PATTERN)) snapshot.push({ part, xml: match[0] });
  }
  return snapshot;
}

function verificationText(document: DocxDocument): string {
  // The comparison engine may legitimately move internal paragraph bookmarks
  // while preserving the rejected/accepted document text. Verification must
  // therefore use physical paragraph/run text, not treat the internal anchor
  // layout of a generated redline as operative content.
  return document.getParagraphs().map((paragraph) => getParagraphRuns(paragraph).map((run) => run.text).join('')).join('\n');
}

type TrackedCharacter = { text: string; revisionWrapped: boolean; run?: Element };

function trackedCharacters(paragraph: Element, projection: 'accept' | 'reject'): TrackedCharacter[] {
  const characters: TrackedCharacter[] = [];
  const visit = (node: Node, wrappers: Set<string>, run?: Element): void => {
    if (node.nodeType !== 1) return;
    const element = node as Element;
    if (element.localName === 'rPr') return;
    const nextWrappers = new Set(wrappers);
    if (['ins', 'del', 'moveFrom', 'moveTo'].includes(element.localName)) nextWrappers.add(element.localName);
    const nextRun = element.localName === 'r' ? element : run;
    const excluded = projection === 'accept'
      ? nextWrappers.has('del') || nextWrappers.has('moveFrom')
      : nextWrappers.has('ins') || nextWrappers.has('moveTo');
    // Deleted text is w:delText; every other character comes from the shared
    // run-content definition (w:t, w:tab, w:br, w:sym), so these offsets stay
    // in the coordinate space of getParagraphRuns that the spans use.
    const contribution = element.localName === 'delText'
      ? element.textContent ?? ''
      : runContentVisibleText(element);
    if (contribution !== null) {
      if (!excluded) {
        for (const character of contribution) {
          characters.push({ text: character, revisionWrapped: nextWrappers.size > 0, run: nextRun });
        }
      }
      return;
    }
    for (const child of Array.from(element.childNodes)) visit(child, nextWrappers, nextRun);
  };
  visit(paragraph, new Set());
  return characters;
}

function runHasPropertyChange(run: Element | undefined): boolean {
  if (!run) return false;
  return Array.from(run.getElementsByTagNameNS('*', 'rPrChange')).length > 0;
}

function directRunProperties(run: Element | undefined, localName: string): Element[] {
  if (!run) return [];
  const rPr = Array.from(run.childNodes).find((child): child is Element =>
    child.nodeType === 1 && (child as Element).localName === 'rPr');
  return rPr ? Array.from(rPr.childNodes).filter((child): child is Element =>
    child.nodeType === 1 && (child as Element).localName === localName) : [];
}

function runMatchesRetainedFormat(run: Element | undefined, format: RetainedFormat): boolean {
  const underline = directRunProperties(run, 'u');
  const highlight = directRunProperties(run, 'highlight');
  const underlineMatches = format.underline === undefined || (format.underline === 'none'
    ? underline.length === 0
    : underline.length === 1 && ['', 'single'].includes(underline[0]!.getAttribute('w:val') ?? ''));
  const highlightMatches = format.highlight === undefined || (format.highlight === 'none'
    ? highlight.length === 0
    : highlight.length === 1 && highlight[0]!.getAttribute('w:val') === format.highlight);
  return underlineMatches && highlightMatches;
}

function retainedFormattingDiagnosticPassed(diagnostic: RetainedFormattingReport['diagnostics'][number]): boolean {
  return diagnostic.textRevisionOverlaps === 0
    && diagnostic.emittedPropertyRanges > 0
    && diagnostic.propertyCoverageComplete
    && diagnostic.textMatches
    && diagnostic.propertyStateMatches;
}

/**
 * Certify native run-property revisions without trusting comparator summary
 * statistics, and reject text-revision wrappers over property-only intervals.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see #998
 */
export function certifyRetainedFormatting(document: DocxDocument, spans: ResolvedRetainedSpan[]): RetainedFormattingReport {
  const diagnostics: RetainedFormattingReport['diagnostics'] = spans.map((span) => {
    const paragraph = document.getParagraphElementById(span.paragraphId);
    if (!paragraph) {
      return {
        operationId: span.operationId,
        paragraphId: span.paragraphId,
        revisedStart: span.start,
        revisedEnd: span.end,
        sourceStart: span.sourceStart,
        sourceEnd: span.sourceEnd,
        properties: span.changedProperties ?? Object.keys(span.format).sort() as Array<'highlight' | 'underline'>,
        emittedPropertyRanges: 0,
        textRevisionOverlaps: span.end - span.start,
        propertyCoverageComplete: false,
        textMatches: false,
        propertyStateMatches: false,
      };
    }
    const accept = trackedCharacters(paragraph, 'accept').slice(span.start, span.end);
    const reject = trackedCharacters(paragraph, 'reject').slice(span.sourceStart, span.sourceEnd);
    const textRevisionOverlaps = accept.filter((character) => character.revisionWrapped).length
      + reject.filter((character) => character.revisionWrapped).length
      + Math.max(0, span.end - span.start - accept.length)
      + Math.max(0, span.sourceEnd - span.sourceStart - reject.length);
    const emittedPropertyRanges = new Set(accept.map((character) => character.run).filter(runHasPropertyChange)).size;
    const propertyCoverageComplete = accept.length === span.end - span.start
      && accept.every((character) => runHasPropertyChange(character.run));
    const expectedText = span.expectedText ?? '';
    const textMatches = expectedText.length > 0
      && accept.map((character) => character.text).join('') === expectedText
      && reject.map((character) => character.text).join('') === expectedText;
    const propertyStateMatches = accept.length === span.end - span.start
      && accept.every((character) => runMatchesRetainedFormat(character.run, span.format));
    return {
      operationId: span.operationId,
      paragraphId: span.paragraphId,
      revisedStart: span.start,
      revisedEnd: span.end,
      sourceStart: span.sourceStart,
      sourceEnd: span.sourceEnd,
      properties: span.changedProperties ?? Object.keys(span.format).sort() as Array<'highlight' | 'underline'>,
      emittedPropertyRanges,
      textRevisionOverlaps,
      propertyCoverageComplete,
      textMatches,
      propertyStateMatches,
    };
  });
  const report = {
    declaredSpans: spans.length,
    changedProperties: diagnostics.reduce((sum, diagnostic) => sum + diagnostic.properties.length, 0),
    emittedPropertyRanges: diagnostics.reduce((sum, diagnostic) => sum + diagnostic.emittedPropertyRanges, 0),
    textRevisionOverlaps: diagnostics.reduce((sum, diagnostic) => sum + diagnostic.textRevisionOverlaps, 0),
    diagnostics,
    passed: true,
  };
  report.passed = diagnostics.every(retainedFormattingDiagnosticPassed);
  return report;
}

function directRunPropertySignature(run: Element): string {
  for (const child of Array.from(run.childNodes)) {
    if (child.nodeType === 1 && (child as Element).localName === 'rPr') return (child as Element).toString();
  }
  return '';
}

/**
 * The paragraph an edit or a formatting source names, if compile can work in
 * it. Fields (complex or simple) and hyperlinks still close the whole paragraph. An inline
 * content control does not: it is an opaque atom the edit must leave alone
 * (see `assertContentControlHunks`), unless it is nested in another inline
 * container, where text cannot be placed beside it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.31
 * @see https://github.com/UseJunior/safe-docx/issues/1748
 */
function assertAdmittedStructure(document: ParagraphLookup, id: string, use: 'edit' | 'format-source' = 'edit'): Element {
  const paragraph = document.getParagraphElementById(id);
  if (!paragraph) throw new DocxMarkdocError('MISSING_ANCHOR', `Paragraph ${id} was not found.`);
  // A simple field closes the paragraph to edits but, as before #1828, may still lend its formatting to an insertion.
  const unsupportedDescendants = new Set(['fldChar', 'instrText', 'hyperlink', ...(use === 'edit' ? ['fldSimple'] : [])]);
  const encountered = Array.from(paragraph.getElementsByTagName('*'))
    .map((element) => element.localName)
    .filter((name) => unsupportedDescendants.has(name));
  if (encountered.length > 0) {
    throw new DocxMarkdocError(
      'UNSUPPORTED_EDIT_STRUCTURE',
      `Paragraph ${id} contains unsupported ${[...new Set(encountered)].sort().join(', ')} structure.`,
    );
  }
  if (paragraphContentControls(paragraph).unsupported) {
    throw new DocxMarkdocError(
      CONTENT_CONTROL_EDIT_UNSUPPORTED,
      `Paragraph ${id} holds a content control inside a tracked change, hyperlink or other inline container; compile cannot place text beside it, so the paragraph is read-only.`,
      { paragraphId: id, reason: 'nested-content-control' },
    );
  }
  return paragraph;
}

const CONTENT_CONTROL_EDIT_UNSUPPORTED = 'CONTENT_CONTROL_EDIT_UNSUPPORTED';

type ContentControlRefusal = 'inside' | 'crosses-edge' | 'delete-paragraph' | 'retain-format' | 'control-changed';

function contentControlError(
  reason: ContentControlRefusal,
  operationId: string,
  paragraphId: string,
  control: InlineContentControl,
): DocxMarkdocError {
  const label = `content control ${contentControlLabel(control)}`;
  const messages: Record<ContentControlRefusal, string> = {
    inside: `Operation ${operationId} would change text inside ${label} in paragraph ${paragraphId}. Compile edits only the text around an inline content control; change the control's content in Word.`,
    'crosses-edge': `Operation ${operationId} would change text across the edge of ${label} in paragraph ${paragraphId}. Keep the control's text "${control.text}" as it is and change only the text before or after it.`,
    'delete-paragraph': `Operation ${operationId} would delete paragraph ${paragraphId}, which holds ${label}. Compile does not delete inline content controls; delete the paragraph in Word.`,
    'retain-format': `Operation ${operationId} would reformat text inside ${label} in paragraph ${paragraphId}. Retained formatting applies only to text outside inline content controls.`,
    'control-changed': `Operation ${operationId} changed ${label} in paragraph ${paragraphId}; the edit was refused.`,
  };
  return new DocxMarkdocError(CONTENT_CONTROL_EDIT_UNSUPPORTED, messages[reason], {
    operationId,
    paragraphId,
    reason,
    contentControl: contentControlDetail(control),
  });
}

/**
 * Refuse any hunk that would change an inline content control. A hunk may
 * delete or replace text up to either edge, and a pure insertion may sit at
 * an edge (it is written outside the control); a hunk that removes text on
 * both sides of a control, or any of its text, or inserts strictly inside it,
 * is refused with the control's alias and tag.
 */
function assertContentControlHunks(
  operationId: string,
  paragraphId: string,
  hunks: readonly Pick<TextHunk, 'start' | 'end'>[],
  controls: readonly InlineContentControl[],
): void {
  for (const hunk of hunks) {
    for (const control of controls) {
      if (!hunkTouchesControl(hunk, control)) continue;
      const inside = hunk.start >= control.start && hunk.end <= control.end;
      throw contentControlError(inside ? 'inside' : 'crosses-edge', operationId, paragraphId, control);
    }
  }
}

/** Serialized inline content controls, compared before and after an edit. */
function contentControlSnapshot(paragraph: Element): string[] {
  return paragraphContentControls(paragraph).controls.map((control) => control.element.toString());
}

/** @internal */
export type TextHunk = { start: number; end: number; replacement: string; revisedStart: number; revisedEnd: number };
type TextToken = { text: string; start: number; end: number };

function textTokens(text: string): TextToken[] {
  const tokens: TextToken[] = [];
  const pattern = /\s+|[\p{L}\p{N}\p{M}_]+|[^\s\p{L}\p{N}\p{M}_]/gu;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    tokens.push({ text: match[0], start, end: start + match[0].length });
  }
  return tokens;
}

/**
 * Produce minimal source ranges from an LCS alignment. The bounded matrix is
 * deliberate: formatting inheritance must fail closed instead of switching to
 * a heuristic for pathologically large, wholly rewritten paragraphs.
 */
function textHunks(before: string, after: string): TextHunk[] {
  const sourceTokens = textTokens(before);
  const revisedTokens = textTokens(after);
  const n = sourceTokens.length;
  const m = revisedTokens.length;
  if (n * m > 8_000_000) {
    throw new DocxMarkdocError(
      'FORMATTING_ALIGNMENT_TOO_COMPLEX',
      `Paragraph alignment requires ${n * m} cells; split the change into smaller source units.`,
    );
  }
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i * width + j] = sourceTokens[i]!.text === revisedTokens[j]!.text
        ? 1 + lcs[(i + 1) * width + j + 1]!
        : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
  }
  const result: TextHunk[] = [];
  let source = 0;
  let revised = 0;
  let open: TextHunk | null = null;
  const flush = (): void => {
    if (open) result.push(open);
    open = null;
  };
  while (source < n || revised < m) {
    if (source < n && revised < m && sourceTokens[source]!.text === revisedTokens[revised]!.text) {
      flush();
      source += 1;
      revised += 1;
    } else if (revised < m && (source === n || lcs[source * width + revised + 1]! >= lcs[(source + 1) * width + revised]!)) {
      const sourceOffset = source < n ? sourceTokens[source]!.start : before.length;
      open ??= { start: sourceOffset, end: sourceOffset, replacement: '', revisedStart: revisedTokens[revised]!.start, revisedEnd: revisedTokens[revised]!.start };
      open.replacement += revisedTokens[revised]!.text;
      open.revisedEnd = revisedTokens[revised]!.end;
      revised += 1;
    } else {
      const revisedOffset = revised < m ? revisedTokens[revised]!.start : after.length;
      open ??= { start: sourceTokens[source]!.start, end: sourceTokens[source]!.start, replacement: '', revisedStart: revisedOffset, revisedEnd: revisedOffset };
      open.end = sourceTokens[source]!.end;
      source += 1;
    }
  }
  flush();
  return result;
}

/** @internal */
export type RunSpan = { start: number; end: number; run: Element; signature: string; control?: InlineContentControl };

export type ResolvedRetainedSpan = RetainedFormatSpan & {
  operationId: string;
  paragraphId: string;
  sourceStart: number;
  sourceEnd: number;
  expectedText: string;
  changedProperties?: Array<'highlight' | 'underline'>;
};

function runSpans(paragraph: Element): RunSpan[] {
  const { controls } = paragraphContentControls(paragraph);
  let offset = 0;
  return getParagraphRuns(paragraph).filter((run) => run.text.length > 0).map((run) => {
    const control = controlForRun(run.r, paragraph, controls);
    const span: RunSpan = { start: offset, end: offset + run.text.length, run: run.r, signature: directRunPropertySignature(run.r), ...(control ? { control } : {}) };
    offset = span.end;
    return span;
  });
}

function directRunPropertiesForSource(run: Element, localName: string): Element[] {
  const rPr = Array.from(run.childNodes).find((child): child is Element =>
    child.nodeType === 1 && (child as Element).localName === 'rPr');
  return rPr === undefined ? [] : Array.from(rPr.childNodes).filter((child): child is Element =>
    child.nodeType === 1 && (child as Element).localName === localName);
}

function propertyValue(property: Element): string {
  return (property.getAttribute('w:val') ?? '').toLowerCase();
}

function changedRetainedProperties(run: Element, format: RetainedFormat): Array<'highlight' | 'underline'> {
  const underline = directRunPropertiesForSource(run, 'u');
  const highlight = directRunPropertiesForSource(run, 'highlight');
  const changed: Array<'highlight' | 'underline'> = [];
  if (format.underline !== undefined && (format.underline === 'none'
    ? underline.some((property) => propertyValue(property) !== 'none')
    : underline.length !== 1 || !['', 'single', '1', 'true', 'on'].includes(propertyValue(underline[0]!)))) changed.push('underline');
  if (format.highlight !== undefined && (format.highlight === 'none'
      ? highlight.some((property) => propertyValue(property) !== 'none')
      : highlight.length !== 1 || propertyValue(highlight[0]!) !== format.highlight)) changed.push('highlight');
  return changed.sort();
}

/** The source interval a retain-format span over common text maps back to. */
function retainedSourceRange(span: Pick<RetainedFormatSpan, 'start' | 'end'>, hunks: readonly TextHunk[]): { sourceStart: number; sourceEnd: number } {
  const delta = hunks
    .filter((hunk) => hunk.revisedEnd <= span.start)
    .reduce((sum, hunk) => sum + hunk.replacement.length - (hunk.end - hunk.start), 0);
  return { sourceStart: span.start - delta, sourceEnd: span.end - delta };
}

function mapRetainedSpan(
  operationId: string,
  paragraphId: string,
  span: RetainedFormatSpan,
  hunks: TextHunk[],
  sourceSpans: RunSpan[],
  sourceText: string,
): ResolvedRetainedSpan {
  const overlapsChange = hunks.some((hunk) => {
    if (hunk.revisedStart === hunk.revisedEnd) {
      return hunk.start !== hunk.end && hunk.revisedStart > span.start && hunk.revisedStart < span.end;
    }
    return hunk.revisedStart < span.end && hunk.revisedEnd > span.start;
  });
  if (overlapsChange) {
    throw new DocxMarkdocError('NON_COMMON_RETAINED_SCOPE', `Operation ${operationId} retain-format span overlaps changed text.`);
  }
  const { sourceStart, sourceEnd } = retainedSourceRange(span, hunks);
  const touched = sourceSpans.filter((candidate) => candidate.start < sourceEnd && candidate.end > sourceStart);
  if (touched.length === 0 || sourceStart < 0 || sourceEnd <= sourceStart) {
    throw new DocxMarkdocError('NON_COMMON_RETAINED_SCOPE', `Operation ${operationId} retain-format span cannot be mapped to source text.`);
  }
  const control = touched.find((candidate) => candidate.control)?.control;
  if (control) throw contentControlError('retain-format', operationId, paragraphId, control);
  if (new Set(touched.map((candidate) => candidate.signature)).size !== 1) {
    throw new DocxMarkdocError('MIXED_FORMAT_RETAINED_SCOPE', `Operation ${operationId} retain-format span crosses multiple source formatting classes.`);
  }
  const changedProperties = changedRetainedProperties(touched[0]!.run, span.format);
  if (changedProperties.length === 0) {
    throw new DocxMarkdocError('NOOP_RETAINED_FORMAT', `Operation ${operationId} retain-format declaration changes no admitted direct property.`);
  }
  return { ...span, operationId, paragraphId, sourceStart, sourceEnd, expectedText: sourceText.slice(sourceStart, sourceEnd), changedProperties };
}

function uniqueSourceTemplate(spans: RunSpan[], sourceText: string, needle: string, id: string): Element {
  const start = sourceText.indexOf(needle);
  if (!needle || start < 0 || sourceText.indexOf(needle, start + needle.length) >= 0) {
    throw new DocxMarkdocError('INVALID_FORMAT_SOURCE', `Paragraph ${id} format-source must identify one non-empty source substring.`);
  }
  const touched = spans.filter((span) => span.start < start + needle.length && span.end > start);
  const control = touched.find((span) => span.control)?.control;
  if (control) {
    throw new DocxMarkdocError(
      'INVALID_FORMAT_SOURCE',
      `Paragraph ${id} format-source must name text outside content control ${contentControlLabel(control)}.`,
      { paragraphId: id, contentControl: contentControlDetail(control) },
    );
  }
  const signatures = new Set(touched.map((span) => span.signature));
  if (touched.length === 0 || signatures.size !== 1) {
    throw new DocxMarkdocError('AMBIGUOUS_FORMAT_SOURCE', `Paragraph ${id} format-source crosses multiple run formats.`);
  }
  return touched[0]!.run;
}

function insertionFormatSource(document: ParagraphLookup, operation: InsertOperation): string | undefined {
  const sourceId = operation.styleSourceId ?? operation.anchorId;
  const paragraph = assertAdmittedStructure(document, sourceId, 'format-source');
  const sourceText = getParagraphText(paragraph);
  const spans = runSpans(paragraph);
  const withControls = hasContentControl(paragraph);
  // A content control's runs never lend their formatting to new text (#1748).
  const outside = spans.filter((span) => !span.control);
  const signatures = new Set(outside.map((span) => span.signature));
  if (withControls && operation.formatSource === undefined) {
    if (outside.length === 0) {
      throw new DocxMarkdocError(
        'MIXED_FORMATTING_REQUIRES_DETAIL',
        `Insertion ${operation.operationId} takes its formatting from paragraph ${sourceId}, whose text is all inside content controls; set style-source to another paragraph.`,
      );
    }
    if (signatures.size === 1) {
      // Pin docx-core's template to a run outside every control: by default it
      // takes the longest run, which may be the control's.
      const pinned = [...outside].sort((left, right) => (right.end - right.start) - (left.end - left.start))
        .map((span) => sourceText.slice(span.start, span.end))
        .find((text) => sourceText.indexOf(text) === sourceText.lastIndexOf(text));
      // No unique outside text: applyOperations rewrites the insertion with an outside run (insertionTemplate).
      return pinned;
    }
  } else if (signatures.size <= 1 && !withControls) {
    return operation.formatSource;
  }
  if (operation.formatSource === undefined) {
    throw new DocxMarkdocError(
      'MIXED_FORMATTING_REQUIRES_DETAIL',
      `Insertion ${operation.operationId} uses mixed-format source ${sourceId}; set format-source to a unique source substring.`,
    );
  }
  uniqueSourceTemplate(spans, sourceText, operation.formatSource, sourceId);
  return operation.formatSource;
}

/** The single source run a hunk can inherit from, or undefined at an ambiguous formatting boundary. */
function unambiguousTemplate(spans: RunSpan[], hunk: Pick<TextHunk, 'start' | 'end'>): Element | undefined {
  const touched = spans.filter((span) => span.start < hunk.end && span.end > hunk.start);
  if (touched.length > 0) {
    if (touched.some((span) => span.control)) return undefined;
    const signatures = new Set(touched.map((span) => span.signature));
    return signatures.size === 1 ? touched[0]!.run : undefined;
  }
  const leftNeighbour = [...spans].reverse().find((span) => span.end <= hunk.start);
  const rightNeighbour = spans.find((span) => span.start >= hunk.start);
  // An inline content control is an atom, not a formatting source: text typed
  // at its edge takes the formatting of the plain run on its other side, or,
  // with none there, of the nearest plain run (#1748).
  let left = leftNeighbour?.control ? undefined : leftNeighbour;
  let right = rightNeighbour?.control ? undefined : rightNeighbour;
  if (!left && !right && (leftNeighbour?.control || rightNeighbour?.control)) {
    left = [...spans].reverse().find((span) => !span.control && span.end <= hunk.start);
    right = spans.find((span) => !span.control && span.start >= hunk.start);
  }
  if (left && right && left.signature === right.signature) return left.run;
  if (!left && right) return right.run;
  if (left && !right) return left.run;
  return undefined;
}

const RANGE_MARKERS = new Set([
  'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd', 'permStart', 'permEnd',
  'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
  'customXmlInsRangeStart', 'customXmlInsRangeEnd', 'customXmlDelRangeStart', 'customXmlDelRangeEnd',
  'customXmlMoveFromRangeStart', 'customXmlMoveFromRangeEnd', 'customXmlMoveToRangeStart', 'customXmlMoveToRangeEnd',
]);

/** Text offsets of range markers (bookmarks, comment ranges, permissions) inside a paragraph. */
function rangeMarkerOffsets(paragraph: Element): number[] {
  const lengths = new Map(getParagraphRuns(paragraph).map((run) => [run.r, run.text.length]));
  const offsets: number[] = [];
  let offset = 0;
  const visit = (node: Element): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType !== 1) continue;
      const element = child as Element;
      const length = lengths.get(element);
      if (length !== undefined) offset += length;
      else if (RANGE_MARKERS.has(element.localName)) offsets.push(offset);
      else if (element.localName !== 'r') visit(element);
    }
  };
  visit(paragraph);
  return offsets;
}

const RUN_TEXT = new Set<string>([W.rPr, W.t, W.tab, W.br, 'cr', 'noBreakHyphen', 'softHyphen', 'sym', 'lastRenderedPageBreak']);

/** Text offsets where a paragraph holds something a reader of its text cannot see. */
function nonTextOffsets(paragraph: Element): number[] {
  const lengths = new Map(getParagraphRuns(paragraph).map((run) => [run.r, run.text.length]));
  const offsets: number[] = [];
  let offset = 0;
  const visit = (node: Element): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType !== 1) continue;
      const element = child as Element;
      if ([W.pPr, 'sdtPr', 'sdtEndPr', 'proofErr'].includes(element.localName)) continue;
      if (element.localName !== W.r) {
        if (element.namespaceURI !== OOXML.W_NS || element.childNodes.length === 0) offsets.push(offset);
        else visit(element);
        continue;
      }
      const length = lengths.get(element) ?? 0;
      const textOnly = Array.from(element.childNodes).every((content) => content.nodeType !== 1 || RUN_TEXT.has((content as Element).localName));
      // Where in a mixed run the other content stands does not matter: nothing is joined across that run.
      if (!textOnly) for (let at = offset; at <= offset + length; at += 1) offsets.push(at);
      offset += length;
    }
  };
  visit(paragraph);
  return offsets;
}

/**
 * A pure insertion that starts or ends with a space has an equivalent offset
 * one space away: inserting "up to " before "[Number]" equals inserting
 * " up to" before the preceding space. When the token diff lands an insertion
 * on an ambiguous formatting boundary, look for such equivalent offsets
 * across U+0020 only, never past a neighbouring hunk or any range marker
 * (bookmark, comment range, permission), so marker membership cannot change.
 * The first in-run offset in each direction is a candidate; the insertion
 * moves only when every candidate inherits the same formatting. Text is
 * identical at every offset. Otherwise the hunk is unchanged and the edit
 * still fails closed, so this never chooses between two formats.
 *
 * @internal Exported for unit tests.
 * @see https://github.com/UseJunior/safe-docx/issues/1167
 */
export function placeInsertionHunks(hunks: TextHunk[], spans: RunSpan[], source: string, markers: number[]): TextHunk[] {
  const signatureOf = (run: Element): string | undefined => spans.find((span) => span.run === run)?.signature;
  return hunks.map((hunk, index) => {
    if (hunk.start !== hunk.end || hunk.replacement.length === 0 || unambiguousTemplate(spans, hunk)) return hunk;
    const lower = index > 0 ? hunks[index - 1]!.end : 0;
    const upper = index < hunks.length - 1 ? hunks[index + 1]!.start : source.length;
    const crossesMarker = (a: number, b: number): boolean => markers.some((marker) => marker >= Math.min(a, b) && marker <= Math.max(a, b));
    const candidates: TextHunk[] = [];
    let left = hunk;
    while (left.start > lower && source[left.start - 1] === ' ' && left.replacement.endsWith(' ')) {
      const offset = left.start - 1;
      left = { start: offset, end: offset, replacement: ` ${left.replacement.slice(0, -1)}`, revisedStart: left.revisedStart - 1, revisedEnd: left.revisedEnd - 1 };
      if (crossesMarker(hunk.start, offset)) break;
      if (unambiguousTemplate(spans, left)) { candidates.push(left); break; }
    }
    let right = hunk;
    while (right.start < upper && source[right.start] === ' ' && right.replacement.startsWith(' ')) {
      const offset = right.start + 1;
      right = { start: offset, end: offset, replacement: `${right.replacement.slice(1)} `, revisedStart: right.revisedStart + 1, revisedEnd: right.revisedEnd + 1 };
      if (crossesMarker(hunk.start, offset)) break;
      if (unambiguousTemplate(spans, right)) { candidates.push(right); break; }
    }
    if (candidates.length === 0) return hunk;
    const signatures = new Set(candidates.map((candidate) => signatureOf(unambiguousTemplate(spans, candidate)!)));
    return signatures.size === 1 ? candidates[0]! : hunk;
  });
}

/**
 * Body-paragraph hunks, with boundary insertions moved to an equivalent in-run
 * offset when the edit inherits formatting. Preflight, application and
 * rationale ranges all call this, so they agree on every hunk offset.
 */
function bodyTextHunks(before: string, after: string, paragraph: Element, declaresFormatting: boolean): TextHunk[] {
  const scan = paragraphContentControls(paragraph);
  const controls = scan.unsupported ? [] : scan.controls;
  let hunks = textHunks(before, after);
  // The plain diff stands unless it reaches into a control; only then align each control as a unit.
  if (controls.length > 0 && hunks.some((hunk) => controls.some((control) => hunkTouchesControl(hunk, control)))) {
    hunks = controlAlignedHunks(before, after, controls) ?? hunks;
  }
  if (declaresFormatting) return hunks;
  // A content control's edges are markers too: an insertion never slides into or across a control.
  const controlEdges = controls.flatMap((control) => [control.start, control.end]);
  const spans = runSpans(paragraph);
  const edges = [...rangeMarkerOffsets(paragraph), ...controlEdges];
  return joinHunksAcrossSpaces(placeInsertionHunks(hunks, spans, before, edges), paragraph, before, controlEdges);
}

/**
 * Join replacements that only unchanged spaces separate, so that a reader sees
 * one phrase replaced by another instead of alternating words. Both sides of
 * the join must replace text, the text between must have one formatting, and
 * nothing that is not text may lie between: no range marker, content control,
 * note reference, picture, equation or field.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/846
 * @see https://github.com/UseJunior/safe-docx/issues/1957
 */
function joinHunksAcrossSpaces<T extends TextHunk>(hunks: T[], paragraph: Element, source: string, controlEdges: readonly number[] = []): T[] {
  const spans = runSpans(paragraph);
  const edges = [...controlEdges, ...nonTextOffsets(paragraph)];
  const replaces = (hunk: TextHunk) => hunk.end > hunk.start && hunk.replacement.length > 0;
  const joined: T[] = [];
  for (const hunk of hunks) {
    const left = joined.at(-1);
    const between = left ? source.slice(left.end, hunk.start) : '';
    if (left && replaces(left) && /^ +$/u.test(between)
      && !edges.some((edge) => edge > left.start && edge < hunk.end)
      && new Set(spans.filter((span) => span.start < hunk.end && span.end > left.start).map((span) => span.signature)).size === 1) {
      if (hunk.replacement.length === 0 && source.slice(hunk.start, hunk.end).endsWith(between)) {
        // Deleting "into " after a kept space reads the same as deleting " into" and keeping the later space.
        joined[joined.length - 1] = { ...left, end: hunk.end - between.length };
        continue;
      }
      if (!replaces(hunk)) {
        joined.push(hunk);
        continue;
      }
      joined[joined.length - 1] = {
        ...left,
        end: hunk.end,
        replacement: left.replacement + between + hunk.replacement,
        revisedEnd: hunk.revisedEnd,
      };
    } else joined.push(hunk);
  }
  return joined;
}

/** Whether a hunk changes a control: the overlap rule `assertContentControlHunks` refuses. */
function hunkTouchesControl(hunk: Pick<TextHunk, 'start' | 'end'>, control: Pick<InlineContentControl, 'start' | 'end'>): boolean {
  if (hunk.start === hunk.end) return hunk.start > control.start && hunk.start < control.end;
  return control.start === control.end
    ? hunk.start < control.start && hunk.end > control.start
    : hunk.start < control.end && hunk.end > control.start;
}

/** Bound on segment alignments tried while placing content controls in the after state. */
const CONTROL_ALIGNMENT_LIMIT = 2048;

function shiftHunks(hunks: TextHunk[], source: number, revised: number): TextHunk[] {
  return hunks.map((hunk) => ({
    start: hunk.start + source,
    end: hunk.end + source,
    replacement: hunk.replacement,
    revisedStart: hunk.revisedStart + revised,
    revisedEnd: hunk.revisedEnd + revised,
  }));
}

function hunkCost(hunks: readonly TextHunk[]): number {
  return hunks.reduce((sum, hunk) => sum + (hunk.end - hunk.start) + hunk.replacement.length, 0);
}

/**
 * Where an empty control can sit in the after state: its offset carried
 * through the whole-text diff, or either side of a hunk that touches it.
 */
function emptyControlCandidates(offset: number, whole: readonly TextHunk[]): number[] {
  let shifted = offset;
  const candidates = new Set<number>();
  for (const hunk of whole) {
    if (hunk.start <= offset && hunk.end >= offset) {
      candidates.add(hunk.revisedStart);
      candidates.add(hunk.revisedEnd);
    }
    if (hunk.end <= offset && hunk.start < offset) shifted += hunk.replacement.length - (hunk.end - hunk.start);
  }
  candidates.add(shifted);
  return [...candidates].sort((left, right) => left - right);
}

/**
 * Token hunks for a paragraph with inline content controls, diffed with each
 * control as one unit: the control's text is matched to an occurrence of the
 * same text in the after state, in order, and only the plain text between
 * controls is diffed. A word the control shares with the plain text beside it
 * is then not one token, and a repeated word beside a control is never
 * aligned with the control's own text. Among the placements, the one with
 * the smallest change wins (the earliest on a tie). Undefined when the after
 * state does not hold every control's text in order: the edit then changes a
 * control and the whole-text hunks name where.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1748
 */
function controlAlignedHunks(before: string, after: string, controls: readonly InlineContentControl[]): TextHunk[] | undefined {
  let whole: TextHunk[] | undefined;
  let states = new Map<number, { cost: number; hunks: TextHunk[] }>([[0, { cost: 0, hunks: [] }]]);
  let sourceEnd = 0;
  let evaluations = 0;
  const segment = (sourceStart: number, sourceStop: number, revisedStart: number, revisedStop: number): TextHunk[] => {
    evaluations += 1;
    if (evaluations > CONTROL_ALIGNMENT_LIMIT) {
      throw new DocxMarkdocError(
        'FORMATTING_ALIGNMENT_TOO_COMPLEX',
        `Paragraph alignment around content controls needs more than ${CONTROL_ALIGNMENT_LIMIT} placements because a control's text repeats too often in the paragraph; make the edit in Word.`,
      );
    }
    return shiftHunks(textHunks(before.slice(sourceStart, sourceStop), after.slice(revisedStart, revisedStop)), sourceStart, revisedStart);
  };
  for (const [index, control] of controls.entries()) {
    let candidates: number[];
    if (control.text.length === 0) {
      // Where the whole-text diff puts it, right after the previous control's
      // placement, or right before an occurrence of the next control's text.
      whole ??= textHunks(before, after);
      const following = controls.slice(index + 1).find((candidate) => candidate.text.length > 0);
      const beforeNext: number[] = [];
      for (let at = following ? after.indexOf(following.text) : -1; at >= 0; at = after.indexOf(following!.text, at + 1)) beforeNext.push(at);
      candidates = [...new Set([...emptyControlCandidates(control.start, whole), ...states.keys(), ...beforeNext])].sort((left, right) => left - right);
    } else {
      candidates = [];
      for (let index = after.indexOf(control.text); index >= 0; index = after.indexOf(control.text, index + 1)) candidates.push(index);
    }
    const next = new Map<number, { cost: number; hunks: TextHunk[] }>();
    for (const position of candidates) {
      let best: { cost: number; hunks: TextHunk[] } | undefined;
      for (const [revisedEnd, state] of states) {
        if (position < revisedEnd) continue;
        const hunks = segment(sourceEnd, control.start, revisedEnd, position);
        const cost = state.cost + hunkCost(hunks);
        if (!best || cost < best.cost) best = { cost, hunks: [...state.hunks, ...hunks] };
      }
      if (best && !next.has(position + control.text.length)) next.set(position + control.text.length, best);
    }
    if (next.size === 0) return undefined;
    states = next;
    sourceEnd = control.end;
  }
  let result: { cost: number; hunks: TextHunk[] } | undefined;
  for (const [revisedEnd, state] of states) {
    const hunks = segment(sourceEnd, before.length, revisedEnd, after.length);
    const cost = state.cost + hunkCost(hunks);
    if (!result || cost < result.cost) result = { cost, hunks: [...state.hunks, ...hunks] };
  }
  return result?.hunks;
}

/**
 * A detached run carrying the paragraph mark's run properties, for text
 * typed beside a control in a paragraph with no other text (#1748).
 */
function paragraphMarkTemplate(paragraph: Element): Element {
  const owner = paragraph.ownerDocument!;
  const run = owner.createElementNS(OOXML.W_NS, 'w:r');
  const pPr = Array.from(paragraph.childNodes).find((child): child is Element =>
    child.nodeType === 1 && (child as Element).localName === 'pPr');
  const markProperties = pPr ? Array.from(pPr.childNodes).find((child): child is Element =>
    child.nodeType === 1 && (child as Element).localName === 'rPr') : undefined;
  if (markProperties) {
    const rPr = markProperties.cloneNode(true) as Element;
    for (const child of Array.from(rPr.childNodes)) {
      // Revision markers, and the mark-only hidden/math flags (a style separator's vanish would hide the typed text).
      if (child.nodeType === 1 && ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange', 'vanish', 'specVanish', 'oMath'].includes((child as Element).localName)) rPr.removeChild(child);
    }
    run.appendChild(rPr);
  }
  return run;
}

function templateForHunk(
  spans: RunSpan[],
  hunk: TextHunk,
  sourceText: string,
  id: string,
  explicit?: string,
): Element {
  if (explicit !== undefined) return uniqueSourceTemplate(spans, sourceText, explicit, id);
  const template = unambiguousTemplate(spans, hunk);
  if (template) return template;
  const onlyControls = spans.length > 0 && spans.every((span) => span.control);
  if (onlyControls) return paragraphMarkTemplate(spans[0]!.control!.element.parentNode as Element);
  throw new DocxMarkdocError(
    'MIXED_FORMATTING_REQUIRES_DETAIL',
    `Paragraph ${id} replacement crosses a formatting boundary; inspect normalized runs and set format-source to a unique source substring.`,
  );
}

function addRunProps(runFormat: RunFormat | undefined): ReplacementPart['addRunProps'] | undefined {
  if (!runFormat) return undefined;
  return {
    ...(runFormat.underline === undefined ? {} : { underline: runFormat.underline }),
    ...(runFormat.highlight === undefined ? {} : { highlight: runFormat.highlight }),
  };
}

function requireSingleGeneratedHunk(operationId: string, hunks: TextHunk[]): TextHunk {
  const generated = hunks.filter((hunk) => hunk.replacement.length > 0);
  if (generated.length !== 1) {
    throw new DocxMarkdocError(
      'AMBIGUOUS_RUN_FORMAT_SCOPE',
      `Operation ${operationId} run formatting requires exactly one generated replacement hunk.`,
    );
  }
  return generated[0]!;
}

function validateInlineRunFormatSpans(operationId: string, hunks: TextHunk[], spans: RunFormatSpan[]): void {
  const generated = hunks.filter((hunk) => hunk.replacement.length > 0);
  let previousEnd = -1;
  for (const span of spans) {
    if (span.start < previousEnd || span.end <= span.start) {
      throw new DocxMarkdocError('AMBIGUOUS_RUN_FORMAT_SCOPE', `Operation ${operationId} has empty or overlapping inline run-format spans.`);
    }
    previousEnd = span.end;
    const containing = generated.filter((hunk) => span.start >= hunk.revisedStart && span.end <= hunk.revisedEnd);
    if (containing.length !== 1) {
      throw new DocxMarkdocError(
        'RUN_FORMAT_SPAN_OUTSIDE_GENERATED_TEXT',
        `Operation ${operationId} inline run formatting must fall wholly inside one generated replacement hunk.`,
      );
    }
  }
}

function replacementPartsForHunk(
  hunk: TextHunk,
  templateRun: Element,
  spans: RunFormatSpan[],
  operationRunFormat?: RunFormat,
): ReplacementPart[] {
  if (hunk.replacement.length === 0) return [];
  if (operationRunFormat) return [{ text: hunk.replacement, templateRun, addRunProps: addRunProps(operationRunFormat) }];
  const relevant = spans.filter((span) => span.start >= hunk.revisedStart && span.end <= hunk.revisedEnd);
  if (relevant.length === 0) return [{ text: hunk.replacement, templateRun }];
  const parts: ReplacementPart[] = [];
  let offset = 0;
  for (const span of relevant) {
    const localStart = span.start - hunk.revisedStart;
    const localEnd = span.end - hunk.revisedStart;
    if (localStart > offset) parts.push({ text: hunk.replacement.slice(offset, localStart), templateRun });
    parts.push({ text: hunk.replacement.slice(localStart, localEnd), templateRun, addRunProps: addRunProps(span.format) });
    offset = localEnd;
  }
  if (offset < hunk.replacement.length) parts.push({ text: hunk.replacement.slice(offset), templateRun });
  return parts;
}

function insertionTemplate(document: DocxDocument, operation: InsertOperation): Element {
  const sourceId = operation.styleSourceId ?? operation.anchorId;
  const paragraph = assertAdmittedStructure(document, sourceId, 'format-source');
  const sourceText = document.getParagraphTextById(sourceId);
  if (sourceText === null) throw new DocxMarkdocError('MISSING_ANCHOR', `Insertion formatting source ${sourceId} was not found.`);
  const spans = runSpans(paragraph);
  if (operation.formatSource !== undefined) return uniqueSourceTemplate(spans, sourceText, operation.formatSource, sourceId);
  const outside = spans.filter((span) => !span.control);
  if (outside.length === 0) throw new DocxMarkdocError('MIXED_FORMATTING_REQUIRES_DETAIL', `Insertion ${operation.operationId} has no source run template.`);
  return outside[0]!.run;
}

function bodyFormatDeclaration(operation: EditOperation): Parameters<typeof declaresFormatting>[0] {
  const declared = operation as Partial<Record<'formatSource' | 'runFormat' | 'runFormatSpans' | 'retainedFormatSpans', unknown>>;
  return {
    ...(operation.kind === 'replace-source' && typeof declared.formatSource === 'string' ? { formatSource: declared.formatSource } : {}),
    ...(declared.runFormat ? { runFormat: declared.runFormat as RunFormat } : {}),
    ...(Array.isArray(declared.runFormatSpans) ? { runFormatSpans: declared.runFormatSpans as RunFormatSpan[] } : {}),
    ...(Array.isArray(declared.retainedFormatSpans) ? { retainedFormatSpans: declared.retainedFormatSpans } : {}),
  };
}

/** An edit that names its own formatting (or retains spans) keeps the token diff's exact hunk offsets. */
function declaresFormatting(operation: {
  formatSource?: string;
  runFormat?: RunFormat;
  runFormatSpans?: RunFormatSpan[];
  retainedFormatSpans?: unknown[];
}): boolean {
  return operation.formatSource !== undefined || operation.runFormat !== undefined
    || (operation.runFormatSpans?.length ?? 0) > 0 || (operation.retainedFormatSpans?.length ?? 0) > 0;
}

/**
 * Insert text just before `reference`, a child of `parent`, in runs of its own.
 * docx-core joins an insertion to the run on its left, so a placeholder run is
 * put there first and replaced. The placeholder never existed for the reader:
 * with a revision context only the new runs are marked.
 */
function insertBeside(
  document: DocxDocument,
  id: string,
  parent: Node,
  reference: Node | null,
  offset: number,
  replacement: ReplacementPart[],
  ctx: RevisionContext | undefined,
): void {
  const owner = parent.ownerDocument!;
  const placeholder = owner.createElementNS(OOXML.W_NS, 'w:r');
  const text = owner.createElementNS(OOXML.W_NS, 'w:t');
  text.appendChild(owner.createTextNode('\u2060'));
  placeholder.appendChild(text);
  parent.insertBefore(placeholder, reference);
  const previous = placeholder.previousSibling;
  document.replaceTextAtRange({ targetParagraphId: id, start: offset, end: offset + 1, replaceText: replacement });
  if (!ctx) return;
  const first = previous ? previous.nextSibling : parent.firstChild;
  const insertion = createRevisionContainer(owner, 'ins', ctx);
  parent.insertBefore(insertion, first);
  while (insertion.nextSibling && insertion.nextSibling !== reference) insertion.appendChild(insertion.nextSibling);
}

function replacePreservingMixedFormatting(
  document: DocxDocument,
  id: string,
  paragraph: Element,
  before: string,
  hunks: TextHunk[],
  formatSource?: string,
  runFormat?: RunFormat,
  runFormatSpans: RunFormatSpan[] = [],
  operationId = id,
  ctx?: RevisionContext,
): void {
  const spans = runSpans(paragraph);
  const formatted = runFormat ? requireSingleGeneratedHunk(id, hunks) : undefined;
  validateInlineRunFormatSpans(id, hunks, runFormatSpans);
  const { controls } = paragraphContentControls(paragraph);
  assertContentControlHunks(operationId, id, hunks, controls);
  const controlsBefore = contentControlSnapshot(paragraph);
  for (const hunk of [...hunks].reverse()) {
    const templateRun = hunk.replacement.length === 0 ? undefined : templateForHunk(spans, hunk, before, id, formatSource);
    const replacement = templateRun
      ? replacementPartsForHunk(hunk, templateRun, runFormatSpans, hunk === formatted ? runFormat : undefined)
      : [];
    // docx-core joins a pure insertion to the run on its left, which at a
    // control's end edge (or at offset 0 before a leading control) is the
    // control's own run. Write it into a placeholder run outside the control.
    const edge = hunk.start === hunk.end && replacement.length > 0
      ? controls.find((control) => control.end === hunk.start) ?? controls.find((control) => control.start === hunk.start)
      : undefined;
    if (edge) {
      insertBeside(document, id, paragraph, edge.end === hunk.start ? edge.element.nextSibling : edge.element, hunk.start, replacement, ctx);
      continue;
    }
    document.replaceTextAtRange({ targetParagraphId: id, start: hunk.start, end: hunk.end, replaceText: replacement, partFormatting: 'new' }, ctx);
  }
  const controlsAfter = contentControlSnapshot(paragraph);
  const changed = controls.find((_, index) => controlsAfter[index] !== controlsBefore[index]);
  if (controlsAfter.length !== controlsBefore.length || changed) {
    throw contentControlError('control-changed', operationId, id, changed ?? controls[0]!);
  }
}

function validateRunFormatScopes(ir: MarkdocEditIR, source: DocxDocument): ResolvedRetainedSpan[] {
  const retained: ResolvedRetainedSpan[] = [];
  for (const operation of ir.operations) {
    if ('story' in operation && operation.story) continue;
    if (isTableOperation(operation)) continue;
    if (!operation.runFormat && !(operation.runFormatSpans?.length) && !(operation.retainedFormatSpans?.length)) continue;
    if (isInsertOperation(operation)) {
      if (operation.retainedFormatSpans?.length) {
        throw new DocxMarkdocError('NON_COMMON_RETAINED_SCOPE', `Operation ${operation.operationId} cannot retain-format generated insertion text.`);
      }
      if (operation.revisedText.length === 0 || operation.revisedText.replace(/\r\n/gu, '\n').split(/\n{2,}/u).length !== 1) {
        throw new DocxMarkdocError(
          'AMBIGUOUS_RUN_FORMAT_SCOPE',
          `Operation ${operation.operationId} run formatting requires exactly one generated replacement hunk.`,
        );
      }
      insertionFormatSource(source, operation);
      insertionTemplate(source, operation);
      validateInlineRunFormatSpans(operation.operationId, [{ start: 0, end: 0, replacement: operation.revisedText, revisedStart: 0, revisedEnd: operation.revisedText.length }], operation.runFormatSpans ?? []);
      continue;
    }
    const original = source.getParagraphTextById(operation.id);
    if (original === null) throw new DocxMarkdocError('MISSING_ANCHOR', `Paragraph ${operation.id} was not found.`);
    let hunks: TextHunk[];
    try {
      // Same placement the application step uses (retained spans disable sliding).
      hunks = bodyTextHunks(original, operation.revisedText, assertAdmittedStructure(source, operation.id), declaresFormatting(bodyFormatDeclaration(operation)));
    } catch (error) {
      if (operation.retainedFormatSpans?.length && error instanceof DocxMarkdocError
        && error.code === 'FORMATTING_ALIGNMENT_TOO_COMPLEX') {
        throw new DocxMarkdocError('NON_COMMON_RETAINED_SCOPE', `Operation ${operation.operationId} retain-format span exceeds the bounded common-text alignment.`, { cause: error.message });
      }
      throw error;
    }
    if (operation.runFormat) requireSingleGeneratedHunk(operation.operationId, hunks);
    validateInlineRunFormatSpans(operation.operationId, hunks, operation.runFormatSpans ?? []);
    const paragraph = assertAdmittedStructure(source, operation.id);
    const sourceSpans = runSpans(paragraph);
    let previousEnd = -1;
    for (const span of operation.retainedFormatSpans ?? []) {
      if (span.start < previousEnd || span.end <= span.start || span.end > operation.revisedText.length) {
        throw new DocxMarkdocError('AMBIGUOUS_RETAINED_FORMAT_SCOPE', `Operation ${operation.operationId} has empty, overlapping, or out-of-range retain-format spans.`);
      }
      previousEnd = span.end;
      retained.push(mapRetainedSpan(operation.operationId, operation.id, span, hunks, sourceSpans, original));
    }
  }
  return retained;
}

function isInsertOperation(operation: EditOperation): operation is InsertOperation {
  return operation.kind === 'insert-before' || operation.kind === 'insert-after';
}

function isTableRowOperation(operation: EditOperation): operation is TableRowOperation {
  return operation.kind === 'insert-table-rows' || operation.kind === 'delete-table-row';
}

function isTableOperation(operation: EditOperation): operation is TableOperation {
  return isTableRowOperation(operation) || operation.kind === 'insert-table-column';
}

function sourceOperationId(operation: EditOperation): string | null {
  return isInsertOperation(operation) || isTableOperation(operation) ? null : operation.id;
}

function nearestTableCell(paragraph: Element | null): Element | undefined {
  for (let current = paragraph?.parentNode; current; current = current.parentNode) {
    if (current.nodeType === 1 && (current as Element).localName === 'tc') return current as Element;
  }
  return undefined;
}

function nearestTableRow(paragraph: Element | null): Element | undefined {
  for (let current = paragraph?.parentNode; current; current = current.parentNode) {
    if (current.nodeType === 1 && (current as Element).localName === 'tr') return current as Element;
  }
  return undefined;
}

function directChildren(parent: Element, localName: string): Element[] {
  return Array.from(parent.childNodes)
    .filter((child): child is Element => child.nodeType === 1 && (child as Element).localName === localName);
}

const TABLE_CELL_BLOCK_ELEMENTS = new Set(['p', 'tbl', 'sdt', 'customXml', 'altChunk']);

/**
 * A vertical-merge continuation cell does not own independently visible
 * content; Word renders the restart cell's content for the merged region.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.84
 * @see https://github.com/UseJunior/safe-docx/issues/998
 */
function isVerticalMergeContinuation(cell: Element): boolean {
  const tcPr = directChildren(cell, 'tcPr')[0];
  const merge = tcPr ? directChildren(tcPr, 'vMerge')[0] : undefined;
  if (!merge) return false;
  const value = merge.getAttribute('w:val') || merge.getAttribute('val');
  return !value || value === 'continue';
}

async function unchangedPartsEqual(source: Buffer, clean: Buffer, editedStoryParts: ReadonlySet<string> = new Set()): Promise<boolean> {
  const [a, b] = await Promise.all([JSZip.loadAsync(source), JSZip.loadAsync(clean)]);
  const names = new Set([...Object.keys(a.files), ...Object.keys(b.files)]);
  for (const name of names) {
    if (name === 'word/document.xml' || editedStoryParts.has(name)) continue;
    const left = a.file(name);
    const right = b.file(name);
    if (!left || !right) return false;
    const [leftBytes, rightBytes] = await Promise.all([left.async('uint8array'), right.async('uint8array')]);
    if (leftBytes.length !== rightBytes.length) return false;
    for (let i = 0; i < leftBytes.length; i += 1) if (leftBytes[i] !== rightBytes[i]) return false;
  }
  return true;
}

function storyScaffoldXml(xml: string): string {
  const doc = parseXml(xml);
  const internalBookmarkIds = new Set<string>();
  for (const start of Array.from(doc.getElementsByTagNameNS(OOXML.W_NS, W.bookmarkStart))) {
    const name = start.getAttributeNS(OOXML.W_NS, 'name') ?? start.getAttribute('w:name') ?? '';
    if (!name.startsWith('_bk_')) continue;
    const id = start.getAttributeNS(OOXML.W_NS, 'id') ?? start.getAttribute('w:id');
    if (id) internalBookmarkIds.add(id);
    start.parentNode?.removeChild(start);
  }
  for (const end of Array.from(doc.getElementsByTagNameNS(OOXML.W_NS, W.bookmarkEnd))) {
    const id = end.getAttributeNS(OOXML.W_NS, 'id') ?? end.getAttribute('w:id');
    if (id && internalBookmarkIds.has(id)) end.parentNode?.removeChild(end);
  }
  for (const paragraph of admittedStoryParagraphs(doc)) paragraph.parentNode?.removeChild(paragraph);
  const removeFormattingWhitespace = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3 && !(child.nodeValue ?? '').trim()
        && node.nodeType === 1
        && !['t', 'delText', 'instrText', 'delInstrText'].includes((node as Element).localName)) {
        node.removeChild(child);
      } else {
        removeFormattingWhitespace(child);
      }
    }
  };
  removeFormattingWhitespace(doc.documentElement);
  // Prefix placement and xmlns redeclarations can change when an unchanged
  // DrawingML subtree is serialized. Compare expanded names and attributes,
  // not lexical namespace placement, while retaining all non-namespace nodes.
  const canonical = (node: Node): unknown => {
    if (node.nodeType !== 1) return { type: node.nodeType, value: node.nodeValue ?? '' };
    const element = node as Element;
    return {
      name: `${element.namespaceURI ?? ''}:${element.localName}`,
      attributes: Array.from(element.attributes)
        .filter((attribute) => attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/')
        .map((attribute) => `${attribute.namespaceURI ?? ''}:${attribute.localName}=${attribute.value}`)
        .sort(),
      children: Array.from(element.childNodes).map(canonical),
    };
  };
  return JSON.stringify(canonical(doc.documentElement));
}

function scaffoldDifference(expected: string, actual: string): { offset: number; expected: string; actual: string } | null {
  if (expected === actual) return null;
  let offset = 0;
  while (offset < expected.length && offset < actual.length && expected[offset] === actual[offset]) offset += 1;
  return {
    offset,
    expected: expected.slice(Math.max(0, offset - 30), offset + 90),
    actual: actual.slice(Math.max(0, offset - 30), offset + 90),
  };
}

function storyUnresolvedRevisions(xml: string): number {
  const doc = parseXml(xml);
  const revisionNames = ['ins', 'del', 'moveFrom', 'moveTo', 'pPrChange', 'rPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange'];
  return revisionNames.reduce((count, name) => count + doc.getElementsByTagNameNS(OOXML.W_NS, name).length, 0);
}

function storyProtectedContentSignature(xml: string): string {
  const document = parseXml(xml);
  const protectedNames = new Set(['fldChar', 'instrText', 'delInstrText', 'fldSimple', 'hyperlink']);
  return JSON.stringify(Array.from(document.getElementsByTagNameNS(OOXML.W_NS, '*'))
    .filter((element) => protectedNames.has(element.localName))
    .map((element) => ({
      name: element.localName,
      attributes: Array.from(element.attributes)
        .map((attribute) => `${attribute.namespaceURI ?? ''}:${attribute.localName}=${attribute.value}`)
        .sort(),
      ...(['instrText', 'delInstrText', 'fldSimple'].includes(element.localName)
        ? { text: element.textContent ?? '' } : {}),
    })));
}

async function verifyStoryProjections(params: {
  source: Buffer;
  clean: Buffer;
  accepted: Buffer;
  rejected: Buffer;
  edited: ReadonlyMap<string, SelectedStory>;
  unrepresentedChanges?: ReadonlyArray<{ scope: string; sectionIndex: number; role?: string }>;
}): Promise<StoryProjectionReport[]> {
  const packages = await Promise.all([params.source, params.clean, params.accepted, params.rejected].map((buffer) => DocxZip.load(buffer)));
  const inventories = await Promise.all([params.source, params.clean, params.accepted, params.rejected].map(selectedStories));
  const reports: StoryProjectionReport[] = [];
  for (const declared of params.edited.values()) {
    const matched = inventories.map((inventory) => inventory.find((story) => story.id === declared.id));
    const [sourceStory, cleanStory, acceptedStory, rejectedStory] = matched;
    if (!sourceStory || !cleanStory || !acceptedStory || !rejectedStory) {
      throw new DocxMarkdocError('STORY_TOPOLOGY_DRIFT', `Selected story ${declared.id} disappeared during projection.`);
    }
    const [sourceXml, cleanXml, acceptedXml, rejectedXml] = await Promise.all(matched.map((story, index) => packages[index]!.readText(story!.partPath)));
    const relations = await Promise.all(matched.map((story, index) => packages[index]!.readTextOrNull(relationshipPartPath(story!.partPath))));
    const bindingClosurePreserved = matched.every((story) => story!.kind === declared.kind
      && story!.bindings.join(',') === declared.bindings.join(','));
    const sourceText = sourceStory.paragraphsInOrder.map((paragraph) => paragraph.text);
    const cleanText = cleanStory.paragraphsInOrder.map((paragraph) => paragraph.text);
    const rejectAllTextEqualsSource = JSON.stringify(rejectedStory.paragraphsInOrder.map((paragraph) => paragraph.text)) === JSON.stringify(sourceText);
    const acceptAllTextEqualsClean = JSON.stringify(acceptedStory.paragraphsInOrder.map((paragraph) => paragraph.text)) === JSON.stringify(cleanText);
    const rejectAllFormattingEqualsSource = formattingEquivalent(compareFormattingFidelity(sourceXml!, rejectedXml!));
    const acceptAllFormattingEqualsClean = formattingEquivalent(compareFormattingFidelity(cleanXml!, acceptedXml!));
    const [sourceScaffold, cleanScaffold, acceptedScaffold, rejectedScaffold] = [sourceXml!, cleanXml!, acceptedXml!, rejectedXml!].map(storyScaffoldXml);
    const scaffoldProjections = {
      sourceClean: sourceScaffold === cleanScaffold,
      sourceReject: sourceScaffold === rejectedScaffold,
      cleanAccept: cleanScaffold === acceptedScaffold,
    };
    const scaffoldPreserved = Object.values(scaffoldProjections).every(Boolean);
    const [sourceProtected, cleanProtected, acceptedProtected, rejectedProtected] =
      [sourceXml!, cleanXml!, acceptedXml!, rejectedXml!].map(storyProtectedContentSignature);
    const protectedContentPreserved = {
      sourceClean: sourceProtected === cleanProtected,
      sourceReject: sourceProtected === rejectedProtected,
      cleanAccept: cleanProtected === acceptedProtected,
    };
    const scaffoldDifferences = [
      { projection: 'source-reject' as const, difference: scaffoldDifference(sourceScaffold!, rejectedScaffold!) },
      { projection: 'clean-accept' as const, difference: scaffoldDifference(cleanScaffold!, acceptedScaffold!) },
    ].filter((item): item is { projection: 'source-reject' | 'clean-accept'; difference: NonNullable<typeof item.difference> } => item.difference !== null)
      .map(({ projection, difference }) => ({ projection, ...difference }));
    const relationshipsPreserved = relations.every((relation) => relation === relations[0]);
    const unresolvedRevisions = {
      accept: storyUnresolvedRevisions(acceptedXml!),
      reject: storyUnresolvedRevisions(rejectedXml!),
    };
    const unrepresented = declared.bindings.some((binding) => {
      const [ordinal, role] = binding.split(':');
      return params.unrepresentedChanges?.some((change) => change.scope === declared.kind
        && change.sectionIndex === Number(ordinal) && change.role === role) ?? false;
    });
    reports.push({
      storyId: declared.id,
      kind: declared.kind,
      bindings: declared.bindings,
      sourceFingerprint: sourceStory.fingerprint,
      cleanFingerprint: cleanStory.fingerprint,
      rejectAllTextEqualsSource,
      acceptAllTextEqualsClean,
      rejectAllFormattingEqualsSource,
      acceptAllFormattingEqualsClean,
      scaffoldPreserved,
      scaffoldProjections,
      protectedContentPreserved,
      ...(scaffoldDifferences.length ? { scaffoldDifferences } : {}),
      relationshipsPreserved,
      bindingClosurePreserved,
      unresolvedRevisions,
      unrepresented,
      passed: rejectAllTextEqualsSource && acceptAllTextEqualsClean
        && rejectAllFormattingEqualsSource && acceptAllFormattingEqualsClean
        && scaffoldPreserved && Object.values(protectedContentPreserved).every(Boolean)
        && relationshipsPreserved && bindingClosurePreserved
        && unresolvedRevisions.accept === 0 && unresolvedRevisions.reject === 0 && !unrepresented,
    });
  }
  return reports;
}

function assertCrossReferenceTarget(bookmarks: ReadonlyMap<string, BookmarkTarget>, bookmark: string, where: string): void {
  const target = bookmarks.get(bookmark);
  if (!target || target.count !== 1 || !target.paragraph) {
    throw new DocxMarkdocError(
      'XREF_TARGET_MISSING',
      `${where} holds an xref to bookmark ${bookmark}, which ${!target ? 'is not in the source document' : target.count !== 1 ? `is named ${target.count} times` : 'marks no paragraph'}.`,
      { bookmark },
    );
  }
}

function sameSpans(left: readonly CrossReferenceSpan[], right: readonly CrossReferenceSpan[], positions: boolean): boolean {
  return left.length === right.length && left.every((span, index) => {
    const other = right[index]!;
    return span.text === other.text && sameReference(span.reference, other.reference)
      && (!positions || (span.start === other.start && span.end === other.end));
  });
}

/**
 * Hold each paragraph's `{% xref %}` tags to the REF fields of the source
 * paragraph: the same references, with the same cached results, at the same
 * offsets (XREF_DRIFT otherwise). An edit keeps every reference of its before
 * state, in order and with its cached result, and adds none
 * (XREF_EDIT_UNSUPPORTED otherwise): compile edits the text around a field,
 * never the field.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.51
 * @see https://github.com/UseJunior/safe-docx/issues/1260
 */
function validateParagraphCrossReferences(
  source: ParagraphLookup,
  id: string,
  projected: SourceParagraph,
  operation: EditOperation | undefined,
  bookmarks: ReadonlyMap<string, BookmarkTarget>,
): void {
  const element = source.getParagraphElementById(id);
  const found = element ? paragraphCrossReferences(element, { bookmarks }) : undefined;
  const sourceSpans: CrossReferenceSpan[] = (found?.references ?? []).map(({ start, end, text, reference }) => ({ start, end, text, reference }));
  // A REF field import kept as text: any edit of its paragraph would rewrite it.
  const unsupported = found?.unsupported[0];
  if (unsupported && operation && !('anchorId' in operation)) {
    throw unsupportedCrossReferenceError('XREF_SOURCE_UNSUPPORTED', `Paragraph ${id}`, unsupported, { paragraphId: id, operationId: operation.operationId });
  }
  const fromSource = (paragraph: SourceParagraph): void => {
    if (paragraph.originalCrossReferences === undefined && sourceSpans.length > 0) paragraph.originalCrossReferences = sourceSpans;
  };
  // A replace-source has no authored before state; its before state is the source's.
  if (operation?.kind === 'replace-source' && !('anchorId' in operation)) {
    fromSource(projected);
    fromSource(operation);
  }
  if (!sameSpans(projected.originalCrossReferences ?? [], sourceSpans, true)) {
    throw new DocxMarkdocError(
      'XREF_DRIFT',
      `Paragraph ${id} cross-references do not match the source's REF fields; import the document again rather than editing an xref's attributes or cached text.`,
      { paragraphId: id, source: sourceSpans, projected: projected.originalCrossReferences ?? [] },
    );
  }
  if (!operation || 'anchorId' in operation || operation.kind === 'delete-source') return;
  const before = operation.originalCrossReferences ?? [];
  const after = operation.revisedCrossReferences ?? [];
  if (before.length === 0 && after.length === 0) return;
  if (!sameSpans(before, after, false)) {
    throw new DocxMarkdocError(
      'XREF_EDIT_UNSUPPORTED',
      `Edit ${operation.operationId} changes, adds or removes an xref in paragraph ${id}; an edit may change the text around a cross-reference but must keep each xref and its cached result as they are.`,
      { paragraphId: id, operationId: operation.operationId },
    );
  }
  if (operation.retainedFormatSpans?.length || operation.runFormat || operation.runFormatSpans?.length) {
    throw new DocxMarkdocError(
      'XREF_EDIT_UNSUPPORTED',
      `Edit ${operation.operationId} declares run formatting in paragraph ${id}, which holds an xref; run-format and retain-format are not supported beside a cross-reference.`,
      { paragraphId: id, operationId: operation.operationId },
    );
  }
}

/**
 * Text hunks for an edit around cross-references: each stretch of text
 * between two fields is aligned on its own, so no hunk ever covers part of a
 * field's cached result. `boundary` marks a pure insertion that touches a
 * field, which must land outside the field's markers.
 */
type ReferenceHunk = TextHunk & { boundary?: { field: number; side: 'after' | 'before' } };

function hunksAroundCrossReferences(
  before: string,
  after: string,
  beforeReferences: readonly CrossReferenceSpan[],
  afterReferences: readonly CrossReferenceSpan[],
): ReferenceHunk[] {
  const hunks: ReferenceHunk[] = [];
  for (let segment = 0; segment <= beforeReferences.length; segment += 1) {
    const sourceStart = segment === 0 ? 0 : beforeReferences[segment - 1]!.end;
    const sourceEnd = segment === beforeReferences.length ? before.length : beforeReferences[segment]!.start;
    const revisedStart = segment === 0 ? 0 : afterReferences[segment - 1]!.end;
    const revisedEnd = segment === afterReferences.length ? after.length : afterReferences[segment]!.start;
    for (const hunk of textHunks(before.slice(sourceStart, sourceEnd), after.slice(revisedStart, revisedEnd))) {
      const shifted: ReferenceHunk = {
        start: hunk.start + sourceStart,
        end: hunk.end + sourceStart,
        replacement: hunk.replacement,
        revisedStart: hunk.revisedStart + revisedStart,
        revisedEnd: hunk.revisedEnd + revisedStart,
      };
      if (shifted.start === shifted.end) {
        if (segment > 0 && shifted.start === sourceStart) shifted.boundary = { field: segment - 1, side: 'after' };
        else if (segment < beforeReferences.length && shifted.start === sourceEnd) shifted.boundary = { field: segment, side: 'before' };
      }
      hunks.push(shifted);
    }
  }
  return hunks;
}

function enclosingRun(element: Element): Element {
  for (let node: Node | null = element; node; node = node.parentNode) {
    if (node.nodeType === 1 && (node as Element).namespaceURI === OOXML.W_NS && (node as Element).localName === W.r) return node as Element;
  }
  throw new DocxMarkdocError('XREF_EDIT_UNSUPPORTED', 'A field marker sits outside a run.');
}

/**
 * Whether the run holding a field's `begin` marker (side `before`) or `end`
 * marker (side `after`) also holds content outside the field: anything but
 * run properties before `begin`, or after `end`. Word writes each marker in a
 * run of its own; a merged run would leave text outside the field sharing a
 * run with it, which the redline cannot mark without splitting the run.
 */
function markerRunSharesContent(marker: Element, side: 'after' | 'before'): boolean {
  const run = enclosingRun(marker);
  let child: Node = marker;
  while (child.parentNode !== run) child = child.parentNode!;
  for (let node = side === 'before' ? child.previousSibling : child.nextSibling; node; node = side === 'before' ? node.previousSibling : node.nextSibling) {
    if (!(node.nodeType === 1 && (node as Element).namespaceURI === OOXML.W_NS && (node as Element).localName === W.rPr)) return true;
  }
  return false;
}

/**
 * Apply an edit to a paragraph that holds cross-references without touching
 * any field: hunks stay between fields, and an insertion that touches a field
 * goes in a run placed just outside the field's `begin` or `end` marker
 * (Word would otherwise put text typed at a field's edge inside its cached
 * result). The paragraph's fields are re-read afterwards and must be the
 * references of the after state, with their cached results unchanged.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @see https://github.com/UseJunior/safe-docx/issues/1260
 */
function replaceAroundCrossReferences(
  document: DocxDocument,
  id: string,
  paragraph: Element,
  hunks: readonly ReferenceHunk[],
  references: readonly CrossReferenceSpan[],
  revisedReferences: readonly CrossReferenceSpan[],
  before: string,
  revised: string,
  formatSource: string | undefined,
  ctx?: RevisionContext,
): void {
  const unsupportedDescendants = new Set(['hyperlink', 'sdt', 'fldSimple']);
  const encountered = Array.from(paragraph.getElementsByTagName('*')).map((element) => element.localName).filter((name) => unsupportedDescendants.has(name));
  const fieldCount = buildParagraphIndex(paragraph).fields.length;
  if (encountered.length > 0 || fieldCount !== references.length) {
    throw new DocxMarkdocError(
      'UNSUPPORTED_EDIT_STRUCTURE',
      `Paragraph ${id} contains unsupported ${encountered.length > 0 ? [...new Set(encountered)].sort().join(', ') : 'field'} structure beside its cross-references.`,
    );
  }
  for (const field of buildParagraphIndex(paragraph).fields) {
    if (markerRunSharesContent(field.begin.element, 'before') || (field.end && markerRunSharesContent(field.end.element, 'after'))) {
      throw new DocxMarkdocError(
        'XREF_EDIT_UNSUPPORTED',
        `Paragraph ${id} holds a REF field whose marker shares its run with text outside the field; the edit was refused.`,
        { paragraphId: id, reason: 'shared-marker-run' },
      );
    }
  }
  const spans = runSpans(paragraph);
  for (const hunk of [...hunks].reverse()) {
    const templateRun = hunk.replacement.length === 0 ? undefined : templateForHunk(spans, hunk, before, id, formatSource);
    const replacement = templateRun ? replacementPartsForHunk(hunk, templateRun, []) : [];
    if (!hunk.boundary || replacement.length === 0) {
      document.replaceTextAtRange({ targetParagraphId: id, start: hunk.start, end: hunk.end, replaceText: replacement, partFormatting: 'new' }, ctx);
      continue;
    }
    // A one-character placeholder run just outside the field, replaced by the insertion.
    const field = buildParagraphIndex(paragraph).fields[hunk.boundary.field];
    if (!field?.end) throw new DocxMarkdocError('XREF_EDIT_UNSUPPORTED', `Paragraph ${id} lost a field while it was edited.`);
    const marker = enclosingRun(hunk.boundary.side === 'after' ? field.end.element : field.begin.element);
    insertBeside(document, id, marker.parentNode!, hunk.boundary.side === 'after' ? marker.nextSibling : marker, hunk.start, replacement, ctx);
  }
  const bookmarks = documentBookmarkTargets(paragraph.ownerDocument!);
  const reread = paragraphCrossReferences(paragraph, { bookmarks });
  const after = reread.unsupported.length > 0 ? [] : reread.references;
  if (reread.index.text !== revised || !sameSpans(after.map(({ start, end, text, reference }) => ({ start, end, text, reference })), revisedReferences, true)) {
    throw new DocxMarkdocError(
      'XREF_EDIT_UNSUPPORTED',
      `Editing paragraph ${id} would change one of its REF fields; the edit was refused.`,
      { paragraphId: id },
    );
  }
}

/**
 * Compile writes every source footnote and comment body again. A REF field in
 * one that import kept as text (it cannot be an `{% xref %}`) would come back
 * as plain text, so such a note or comment fails with XREF_SOURCE_UNSUPPORTED.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1260
 */
async function assertRewrittenAnnotationReferences(source: DocxDocument, ir: MarkdocEditIR): Promise<void> {
  const bookmarks = documentBookmarkTargets(source.getDocumentXmlClone());
  const parts = { footnote: await source.getFootnotesXmlClone(), comment: await source.getCommentsXmlClone() };
  for (const annotation of ir.annotations) {
    const match = /^(footnote|comment):(\d+)$/u.exec(annotation.id);
    if (!match) continue;
    const kind = match[1] as 'footnote' | 'comment';
    const element = parts[kind]
      ? Array.from(parts[kind]!.getElementsByTagNameNS(OOXML.W_NS, kind)).find((candidate) =>
        ((candidate as Element).getAttributeNS(OOXML.W_NS, 'id') ?? (candidate as Element).getAttribute('w:id')) === match[2]) as Element | undefined
      : undefined;
    for (const paragraph of element ? Array.from(element.getElementsByTagNameNS(OOXML.W_NS, W.p)) as Element[] : []) {
      const unsupported = paragraphCrossReferences(paragraph, { bookmarks }).unsupported[0];
      if (unsupported) throw unsupportedCrossReferenceError('XREF_SOURCE_UNSUPPORTED', `Annotation ${annotation.id}`, unsupported, { annotationId: annotation.id });
    }
  }
}

type ReferenceInventory = { body: number; notes: number; unresolved: Set<string> };

async function referenceInventory(document: DocxDocument): Promise<ReferenceInventory> {
  const body = document.getDocumentXmlClone();
  const bookmarks = documentBookmarkTargets(body);
  const inventory: ReferenceInventory = { body: 0, notes: 0, unresolved: new Set() };
  const parts: Array<[Document | null, 'body' | 'notes']> = [
    [body, 'body'],
    [await document.getFootnotesXmlClone(), 'notes'],
    [await document.getCommentsXmlClone(), 'notes'],
  ];
  for (const [part, kind] of parts) {
    if (!part) continue;
    for (const paragraph of Array.from(part.getElementsByTagNameNS(OOXML.W_NS, W.p)) as Element[]) {
      for (const field of buildParagraphIndex(paragraph).fields) {
        const classification = classifyFieldInstruction(field.instruction);
        if (classification.kind !== 'REF') continue;
        inventory[kind] += 1;
        const target = classification.target ? bookmarks.get(classification.target) : undefined;
        if (!target || target.count !== 1 || !target.paragraph) inventory.unresolved.add(classification.target ?? field.instruction);
      }
    }
  }
  return inventory;
}

/**
 * The compiled document keeps every cross-reference live: with every change
 * accepted, and again with every change rejected, the body holds the REF
 * fields of the same projection of the source, the notes and comments (with
 * every change accepted) hold one REF field per
 * projected `{% xref %}`, and every REF names a bookmark that still marks one
 * paragraph, unless it already did not in the source (a deleted target
 * paragraph, for one, fails with XREF_TARGET_MISSING).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.51
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
 * @see https://github.com/UseJunior/safe-docx/issues/1260
 */
async function verifyCrossReferenceOutput(
  source: { accepted: DocxDocument; rejected: DocxDocument },
  output: { accepted: DocxDocument; rejected: DocxDocument },
  ir: MarkdocEditIR,
  dispositions: ReadonlyArray<{ id: string; as: string }>,
): Promise<void> {
  const [before, after, rejectedBefore, rejectedAfter] = await Promise.all([
    referenceInventory(source.accepted),
    referenceInventory(output.accepted),
    referenceInventory(source.rejected),
    referenceInventory(output.rejected),
  ]);
  const omitted = new Set(dispositions.filter((disposition) => disposition.as === 'omit').map((disposition) => disposition.id));
  const expectedNotes = ir.annotations
    .filter((annotation) => !omitted.has(annotation.id))
    .reduce((count, annotation) => count + annotation.body.reduce((paragraphCount, paragraph) =>
      paragraphCount + new Set(paragraph.runs.flatMap((run) => (run.crossReference ? [run.crossReference.field] : []))).size, 0), 0);
  if (after.body !== before.body || rejectedAfter.body !== rejectedBefore.body || after.notes !== expectedNotes) {
    throw new DocxMarkdocError(
      'XREF_PROJECTION_FAILED',
      `The compiled document holds ${after.body} body and ${after.notes} note and comment REF fields with every change accepted (${rejectedAfter.body} body with every change rejected); expected ${before.body} and ${expectedNotes} (${rejectedBefore.body}).`,
      {
        body: { source: before.body, compiled: after.body },
        rejectedBody: { source: rejectedBefore.body, compiled: rejectedAfter.body },
        notes: { expected: expectedNotes, compiled: after.notes },
      },
    );
  }
  const lost = [
    ...[...after.unresolved].filter((bookmark) => !before.unresolved.has(bookmark)),
    ...[...rejectedAfter.unresolved].filter((bookmark) => !rejectedBefore.unresolved.has(bookmark)),
  ].filter((bookmark, index, all) => all.indexOf(bookmark) === index);
  if (lost.length > 0) {
    throw new DocxMarkdocError(
      'XREF_TARGET_MISSING',
      `The compiled document has REF fields whose bookmark no longer marks a paragraph: ${lost.join(', ')}. Keep the target paragraph, or remove the references to it first.`,
      { bookmarks: lost },
    );
  }
}

type ParagraphLookup = Pick<DocxDocument, 'getParagraphElementById'>;

function validateAgainstSource(ir: MarkdocEditIR, document: DocxDocument): { unsupported: string[]; structuralDiagnostics: StructuralDiagnostic[] } {
  const bodyOperations = ir.operations.filter((operation) => !('story' in operation && operation.story));
  // Formatting donors are source-state dependencies; reject conflicts rather
  // than letting authored operation order choose the formatting snapshot.
  for (const operation of ir.operations.filter(isInsertOperation)) {
    const story = operationStory(operation);
    const donor = operation.styleSourceId ?? operation.anchorId;
    const conflict = ir.operations.find((candidate) =>
      !isInsertOperation(candidate) && !isTableOperation(candidate)
      && operationStory(candidate) === story
      && candidate.kind === 'delete-source'
      && (candidate.id === operation.anchorId || candidate.id === donor));
    if (conflict) throw new DocxMarkdocError('CONFLICTING_INSERT_DEPENDENCY', `Insertion ${operation.operationId} depends on paragraph modified by ${conflict.operationId}.`);
  }
  const { nodes } = document.buildDocumentView({ includeSemanticTags: false, showFormatting: true });
  if (nodes.length !== ir.source.paragraphs || ir.scaffold.length !== nodes.length) {
    throw new DocxMarkdocError('SCAFFOLD_DRIFT', `Expected ${nodes.length} source paragraphs, found ${ir.scaffold.length}.`);
  }
  // All checks below read the same source tree. Keep table and cell identity
  // local to this validation pass, separate from the mutable trial document.
  const paragraphs = document.buildParagraphBookmarkIndex();
  const source: ParagraphLookup = {
    getParagraphElementById(id) {
      return id.startsWith('_bk_') ? paragraphs.get(id) ?? null : document.getParagraphElementById(id);
    },
  };
  const editById = indexSourceEdits(bodyOperations);
  const unsupported = new Set<string>();
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const cellForId = (id: string): Element | undefined => nearestTableCell(source.getParagraphElementById(id));
  const bookmarks = documentBookmarkTargets(document.getDocumentXmlClone());
  nodes.forEach((node, index) => {
    const projected = ir.scaffold[index];
    if (!projected || projected.id !== node.id) {
      throw new DocxMarkdocError('SCAFFOLD_ORDER_DRIFT', `Scaffold position ${index} does not match source anchor ${node.id}.`);
    }
    const sourceText = node.raw_text ?? node.text;
    if (!contentFingerprintMatches(sourceText, projected.fingerprint)) {
      throw new DocxMarkdocError('FINGERPRINT_DRIFT', `Paragraph ${node.id} fingerprint does not match source.`);
    }
    const edit = editById.get(node.id);
    const replacement = edit?.kind === 'replace-source' || edit?.kind === 'delete-source' ? edit : undefined;
    // Only legacy source-only syntax omits the before state. A change block's
    // authored before text is evidence to verify, never a placeholder to replace.
    if (projected.originalTextFromSource && replacement?.originalTextFromSource) {
      projected.originalText = sourceText;
      replacement.originalText = sourceText;
      delete projected.originalTextFromSource;
      delete replacement.originalTextFromSource;
    }
    if (projected.originalText !== sourceText || (replacement && replacement.originalText !== sourceText)) {
      throw new DocxMarkdocError('SOURCE_TEXT_DRIFT', `Paragraph ${node.id} original projection does not match source.`);
    }
    validateParagraphCrossReferences(source, node.id, projected, edit, bookmarks);
    if (node.table_context) unsupported.add('table-grid-operations');
    if (node.footnote_refs?.length) unsupported.add('footnotes');
    if (node.comments?.length) unsupported.add('comments');
  });
  const deletionsByCell = new Map<Element, { paragraphs: Set<Element>; operationId: string }>();
  for (const operation of bodyOperations) {
    const id = sourceOperationId(operation);
    if (!id) continue;
    const node = nodeById.get(id);
    if (!node) throw new DocxMarkdocError('MISSING_ANCHOR', `Operation ${operation.operationId} targets missing paragraph ${id}.`);
    const cell = cellForId(id);
    if ((cell && isVerticalMergeContinuation(cell)) || node.footnote_refs?.length || node.comments?.length) {
      throw new DocxMarkdocError('UNSUPPORTED_EDIT_STRUCTURE', `Operation ${operation.operationId} intersects unsupported structure at ${id}.`);
    }
    if (cell && operation.kind === 'delete-source') {
      const paragraph = source.getParagraphElementById(id);
      if (!paragraph) throw new DocxMarkdocError('MISSING_ANCHOR', `Paragraph ${id} was not found.`);
      const entry = deletionsByCell.get(cell) ?? {
        paragraphs: new Set<Element>(),
        operationId: operation.operationId,
      };
      entry.paragraphs.add(paragraph);
      deletionsByCell.set(cell, entry);
    }
  }
  for (const [cell, entry] of deletionsByCell) {
    const remainingBlocks = Array.from(cell.childNodes)
      .filter((child): child is Element => child.nodeType === 1)
      .filter((child) => TABLE_CELL_BLOCK_ELEMENTS.has(child.localName) && !entry.paragraphs.has(child));
    if (remainingBlocks.at(-1)?.localName !== 'p') {
      throw new DocxMarkdocError(
        'UNSUPPORTED_EDIT_STRUCTURE',
        `Operation ${entry.operationId} would leave a table cell without a trailing paragraph.`,
      );
    }
  }
  for (const operation of bodyOperations.filter(isInsertOperation)) {
    const anchor = nodeById.get(operation.anchorId);
    if (!anchor) {
      throw new DocxMarkdocError('MISSING_ANCHOR', `Operation ${operation.operationId} targets missing paragraph ${operation.anchorId}.`);
    }
    if (anchor.footnote_refs?.length || anchor.comments?.length) {
      throw new DocxMarkdocError('UNSUPPORTED_EDIT_STRUCTURE', `Operation ${operation.operationId} intersects unsupported structure at ${operation.anchorId}.`);
    }
    const styleSource = operation.styleSourceId
      ? nodeById.get(operation.styleSourceId)
      : anchor;
    if (!styleSource) {
      throw new DocxMarkdocError(
        'MISSING_STYLE_SOURCE',
        `Operation ${operation.operationId} names missing style source ${operation.styleSourceId}.`,
      );
    }
    const anchorCell = cellForId(anchor.id);
    const styleCell = cellForId(styleSource.id);
    const crossesTableCell = anchorCell ? styleCell !== anchorCell : styleCell !== undefined;
    if ((anchorCell && isVerticalMergeContinuation(anchorCell))
      || crossesTableCell || styleSource.footnote_refs?.length || styleSource.comments?.length) {
      throw new DocxMarkdocError(
        'UNSUPPORTED_EDIT_STRUCTURE',
        `Operation ${operation.operationId} style source ${styleSource.id} intersects unsupported structure.`,
      );
    }
    // A numbered insertion must state which existing list paragraph supplies
    // its pPr. Merely being adjacent to a list is not enough: the neighboring
    // paragraph may be a different level or a list terminator. DocxDocument
    // then clones that exact pPr, preserving numId, ilvl, style, and ind.
    if (anchor.numbering.is_auto_numbered && !operation.styleSourceId) {
      throw new DocxMarkdocError(
        'NUMBERED_INSERT_REQUIRES_STYLE_SOURCE',
        `Operation ${operation.operationId} inserts beside numbered paragraph ${anchor.id}; provide style-source explicitly.`,
      );
    }
  }

  assertTableColumnConflicts(source, bodyOperations);
  const structuralRows = new Map<Element, TableRowOperation>();
  const deletedRows = new Map<Element, TableRowOperation>();
  for (const operation of bodyOperations.filter(isTableRowOperation)) {
    const anchor = nodeById.get(operation.anchorId);
    if (!anchor) throw new DocxMarkdocError('MISSING_ANCHOR', `Operation ${operation.operationId} targets missing paragraph ${operation.anchorId}.`);
    const row = nearestTableRow(source.getParagraphElementById(operation.anchorId));
    if (!row) throw new DocxMarkdocError('UNSUPPORTED_EDIT_STRUCTURE', `Operation ${operation.operationId} does not target a table row.`);
    const prior = structuralRows.get(row);
    if (prior) {
      throw new DocxMarkdocError('CONFLICTING_TABLE_ROW_OPERATIONS', `Operations ${prior.operationId} and ${operation.operationId} target the same source row.`);
    }
    structuralRows.set(row, operation);
    if (operation.kind === 'delete-table-row') deletedRows.set(row, operation);
  }
  for (const operation of bodyOperations) {
    if (operation.kind === 'insert-table-column') continue;
    if (isTableRowOperation(operation)) {
      if (operation.kind === 'insert-table-rows') {
        const row = nearestTableRow(source.getParagraphElementById(operation.anchorId));
        if (row && deletedRows.has(row)) {
          throw new DocxMarkdocError('STRUCTURAL_ANCHOR_DELETED', `Operation ${operation.operationId} is anchored on a row deleted by the same build.`);
        }
      }
      continue;
    }
    const targetId = isInsertOperation(operation) ? operation.anchorId : operation.id;
    const targetRow = nearestTableRow(source.getParagraphElementById(targetId));
    if (targetRow && deletedRows.has(targetRow)) {
      throw new DocxMarkdocError('STRUCTURAL_TARGET_DELETED', `Operation ${operation.operationId} targets a row deleted by the same build.`);
    }
    if (isInsertOperation(operation) && operation.styleSourceId) {
      const styleRow = nearestTableRow(source.getParagraphElementById(operation.styleSourceId));
      if (styleRow && deletedRows.has(styleRow)) {
        throw new DocxMarkdocError('STRUCTURAL_FORMAT_SOURCE_DELETED', `Operation ${operation.operationId} uses a formatting source in a deleted row.`);
      }
    }
  }
  for (const annotation of ir.annotations) {
    for (const run of annotation.body.flatMap((paragraph) => paragraph.runs)) {
      if (run.crossReference) assertCrossReferenceTarget(bookmarks, run.crossReference.bookmark, `Annotation ${annotation.id}`);
    }
  }
  for (const annotation of ir.annotations) {
    if (annotation.id.startsWith('rationale:')) continue;
    const positions = annotation.anchor.kind === 'point'
      ? [annotation.anchor.point]
      : [annotation.anchor.start, annotation.anchor.end];
    if (positions.some((position) => {
      const row = nearestTableRow(source.getParagraphElementById(position.paragraphId));
      return row !== undefined && deletedRows.has(row);
    })) {
      throw new DocxMarkdocError('STRUCTURAL_ANNOTATION_TARGET_DELETED', `Annotation ${annotation.id} targets a row deleted by the same build.`);
    }
  }
  assertContentControlEdits(bodyOperations, source);
  const structuralDiagnostics = validateStructuralInsertions(nodes, bodyOperations.filter(isInsertOperation).map((operation) => ({
    operationId: operation.operationId,
    position: operation.kind === 'insert-before' ? 'BEFORE' : 'AFTER',
    anchorId: operation.anchorId,
    styleSourceId: operation.styleSourceId,
  })), { runInHeadingIds: collectRunInHeadingIds(document.getParagraphs()) });
  return { unsupported: [...unsupported].sort(), structuralDiagnostics };
}

/**
 * Refuse, before any mutation and in `validate` too, a body edit that would
 * change an inline content control: one that deletes its paragraph, or whose
 * hunks reach inside it or across its edge. Edits beside it pass.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.31
 * @see https://github.com/UseJunior/safe-docx/issues/1748
 */
function assertContentControlEdits(operations: readonly EditOperation[], source: ParagraphLookup): void {
  for (const operation of operations) {
    if (isTableOperation(operation)) continue;
    if (isInsertOperation(operation)) {
      // The same formatting-source rules compile applies, so validate refuses what compile would.
      const styleSource = source.getParagraphElementById(operation.styleSourceId ?? operation.anchorId);
      if (styleSource && hasContentControl(styleSource)) insertionFormatSource(source, operation);
      continue;
    }
    const paragraph = source.getParagraphElementById(operation.id);
    if (!paragraph || !hasContentControl(paragraph)) continue;
    if (operation.kind !== 'delete-source' && (operation.originalCrossReferences?.length ?? 0) > 0) {
      // replaceAroundCrossReferences refuses a control beside cross-references; say so before mutation.
      throw new DocxMarkdocError(
        'UNSUPPORTED_EDIT_STRUCTURE',
        `Paragraph ${operation.id} contains unsupported sdt structure beside its cross-references.`,
      );
    }
    assertAdmittedStructure(source, operation.id);
    const { controls } = paragraphContentControls(paragraph);
    if (controls.length === 0) continue;
    if (operation.kind === 'delete-source') throw contentControlError('delete-paragraph', operation.operationId, operation.id, controls[0]!);
    const original = getParagraphText(paragraph);
    const hunks = bodyTextHunks(original, operation.revisedText, paragraph, declaresFormatting(bodyFormatDeclaration(operation)));
    assertContentControlHunks(operation.operationId, operation.id, hunks, controls);
    for (const span of operation.retainedFormatSpans ?? []) {
      const { sourceStart, sourceEnd } = retainedSourceRange(span, hunks);
      const control = controls.find((candidate) => sourceStart < candidate.end && sourceEnd > candidate.start);
      if (control) throw contentControlError('retain-format', operation.operationId, operation.id, control);
    }
  }
}

export async function validateMarkdocAgainstSource(
  sourceBuffer: Buffer,
  markdoc: string,
  options: { onWarning?: (warning: ValidationIssue) => void } = {},
): Promise<{ ir: MarkdocEditIR; diagnostics: StructuralDiagnostic[] }> {
  const ir = requireMarkdoc(markdoc, { onWarning: options.onWarning });
  if (sha256(sourceBuffer) !== ir.source.sha256) {
    throw new DocxMarkdocError('SOURCE_HASH_DRIFT', 'Source DOCX hash does not match canonical Markdoc.');
  }
  const sourceDocument = await DocxDocument.load(sourceBuffer);
  const { structuralDiagnostics } = validateAgainstSource(ir, sourceDocument);
  return { ir, diagnostics: structuralDiagnostics };
}

function operationStory(operation: EditOperation): string | undefined {
  return 'story' in operation ? operation.story : undefined;
}

function assertStoryFieldRangesUntouched(
  paragraph: Element,
  operationId: string,
  ranges: ReadonlyArray<{ start: number; end: number }>,
): void {
  let offset = 0;
  for (const run of getParagraphRuns(paragraph)) {
    const start = offset;
    const end = start + run.text.length;
    offset = end;
    let inSimpleField = false;
    for (let parent = run.r.parentElement; parent; parent = parent.parentElement) {
      if (parent.namespaceURI === OOXML.W_NS && parent.localName === 'fldSimple') inSimpleField = true;
    }
    if (!run.isFieldResult && !inSimpleField) continue;
    if (ranges.some((range) => range.start === range.end
      ? range.start >= start && range.start <= end
      : range.start < end && range.end > start)) {
      throw new DocxMarkdocError('UNSUPPORTED_STORY_FIELD_EDIT', `Operation ${operationId} intersects a preserved story field result.`);
    }
  }
}

function assertStoryParagraphDeletionPreservesProtectedContent(paragraph: Element, operationId: string): void {
  if (['fldSimple', 'fldChar', 'instrText', 'delInstrText'].some((name) =>
    paragraph.getElementsByTagNameNS(OOXML.W_NS, name).length > 0)) {
    throw new DocxMarkdocError('UNSUPPORTED_STORY_FIELD_EDIT', `Operation ${operationId} cannot delete a preserved story field.`);
  }
  if (paragraph.getElementsByTagNameNS(OOXML.W_NS, W.hyperlink).length > 0) {
    throw new DocxMarkdocError('UNSUPPORTED_STORY_HYPERLINK_EDIT', `Operation ${operationId} cannot delete a preserved story hyperlink.`);
  }
}

async function validateStoriesAgainstSource(
  ir: MarkdocEditIR,
  sourceBuffer: Buffer,
): Promise<Map<string, SelectedStory>> {
  const declarations = ir.stories ?? [];
  if (declarations.length === 0) return new Map();
  const physical = await selectedStories(sourceBuffer);
  if (physical.length !== declarations.length) {
    throw new DocxMarkdocError('STORY_TOPOLOGY_DRIFT', 'Declared story inventory does not match selected physical stories.');
  }
  const storyById = new Map<string, SelectedStory>();
  for (const [index, actual] of physical.entries()) {
    const claimed = declarations[index];
    if (!claimed || claimed.id !== actual.id || claimed.kind !== actual.kind
      || claimed.bindings.join(',') !== actual.bindings.join(',')
      || claimed.fingerprint !== actual.fingerprint || claimed.paragraphs !== actual.paragraphs
      || (claimed.readOnlyParagraphs ?? 0) !== actual.readOnlyParagraphs) {
      throw new DocxMarkdocError('STORY_TOPOLOGY_DRIFT', `Story declaration at position ${index} does not match the pinned source.`);
    }
    storyById.set(actual.id, actual);
  }
  const expected = physical.flatMap((story) => story.paragraphsInOrder.map((paragraph) => ({ story, paragraph })));
  if ((ir.storyScaffold ?? []).length !== expected.length) {
    throw new DocxMarkdocError('STORY_SCAFFOLD_DRIFT', 'Story paragraph scaffold does not match the pinned source.');
  }
  for (const [index, { story, paragraph }] of expected.entries()) {
    const claimed = ir.storyScaffold?.[index];
    if (!claimed || claimed.story !== story.id || claimed.id !== paragraph.id
      || !contentFingerprintMatches(paragraph.text, claimed.fingerprint)
      || claimed.style !== paragraph.style || claimed.originalText !== paragraph.text) {
      throw new DocxMarkdocError('STORY_SCAFFOLD_DRIFT', `Story paragraph at position ${index} does not match the pinned source.`);
    }
  }
  const expectedReadOnly = physical.flatMap((story) => story.readOnlyInOrder);
  if ((ir.storyReadOnly ?? []).length !== expectedReadOnly.length) {
    throw new DocxMarkdocError('STORY_SCAFFOLD_DRIFT', 'Read-only story paragraph inventory does not match the pinned source.');
  }
  for (const [index, expectedParagraph] of expectedReadOnly.entries()) {
    const claimed = ir.storyReadOnly?.[index];
    if (!claimed || claimed.story !== expectedParagraph.story || claimed.ordinal !== expectedParagraph.ordinal
      || claimed.fingerprint !== expectedParagraph.fingerprint || claimed.reason !== expectedParagraph.reason
      || claimed.text !== expectedParagraph.text) {
      throw new DocxMarkdocError('STORY_SCAFFOLD_DRIFT', `Read-only story paragraph at position ${index} does not match the pinned source.`);
    }
  }
  const sourceZip = await DocxZip.load(sourceBuffer);
  const sourceStoryDocs = new Map<string, Document>();
  // Replay all operations on one disposable package. Independent one-op trials
  // miss cumulative cell/root deletion and stale-anchor combinations.
  const trial = await DocxDocument.load(sourceBuffer);
  const deletions = new ParagraphDeletions();
  for (const operation of ir.operations) {
    if (isTableOperation(operation)) continue;
    const storyId = operationStory(operation);
    if (!storyId) continue;
    const story = storyById.get(storyId);
    if (!story) throw new DocxMarkdocError('UNDECLARED_STORY', `Operation ${operation.operationId} names undeclared story ${storyId}.`);
    const anchorId = isInsertOperation(operation) ? operation.anchorId : operation.id;
    if (isInsertOperation(operation) && operation.styleSourceId
      && !story.paragraphsInOrder.some((paragraph) => paragraph.id === operation.styleSourceId)) {
      throw new DocxMarkdocError('STORY_ANCHOR_MISMATCH', `Operation ${operation.operationId} style source is outside ${storyId}.`);
    }
    let storyDom = sourceStoryDocs.get(story.partPath);
    if (!storyDom) {
      storyDom = parseXml(await sourceZip.readText(story.partPath));
      sourceStoryDocs.set(story.partPath, storyDom);
    }
    if (!story.paragraphsInOrder.some((paragraph) => paragraph.id === anchorId)) {
      // A host paragraph can contain a nested text-box paragraph's bookmark.
      // Diagnose the innermost physical bookmark owner, not that host.
      const directBookmarkOwner = anchorId.startsWith('_bk_')
        ? Array.from(storyDom.getElementsByTagNameNS(OOXML.W_NS, W.bookmarkStart))
          .filter((start) => (start.getAttributeNS(OOXML.W_NS, 'name') ?? start.getAttribute('w:name')) === anchorId)
          .map((start) => {
            for (let current = start.parentElement; current; current = current.parentElement) {
              if (current.namespaceURI === OOXML.W_NS && current.localName === W.p) return current;
            }
            return null;
          })
          .find((paragraph) => paragraph && projectedStoryParagraphs(storyDom).includes(paragraph))
        : null;
      const target = directBookmarkOwner ?? findParagraphByBookmarkId(storyDom, anchorId);
      if (target) {
        const ordinal = projectedStoryParagraphs(storyDom).indexOf(target);
        const reason = story.readOnlyInOrder.find((paragraph) => paragraph.ordinal === ordinal)?.reason ?? 'unsupported';
        throw new DocxMarkdocError('UNSUPPORTED_STORY_CONTENT', `Operation ${operation.operationId} targets read-only ${reason} content in ${storyId}.`);
      }
      throw new DocxMarkdocError('STORY_ANCHOR_MISMATCH', `Operation ${operation.operationId} anchor ${anchorId} is not admitted in ${storyId}.`);
    }
    if (isInsertOperation(operation) && operation.retainedFormatSpans?.length) {
      throw new DocxMarkdocError('NON_COMMON_RETAINED_SCOPE', `Story insertion ${operation.operationId} cannot retain-format generated text.`);
    }
    // Trial mutations validate field boundaries and physical cell safety on a
    // disposable document before the intended-clean package is ever built.
    try {
      if (isInsertOperation(operation)) {
        await trial.insertParagraph({
          part: { kind: 'headerFooter', partPath: story.partPath },
          positionalAnchorNodeId: operation.anchorId,
          relativePosition: operation.kind === 'insert-before' ? 'BEFORE' : 'AFTER',
          newText: operation.revisedText,
          styleSourceId: operation.styleSourceId,
          runStyleSourceText: operation.formatSource,
        });
      } else if (operation.kind === 'delete-source') {
        const sourceParagraph = findParagraphByBookmarkId(storyDom, operation.id);
        if (!sourceParagraph) throw new Error('story source paragraph disappeared');
        assertStoryParagraphDeletionPreservesProtectedContent(sourceParagraph, operation.operationId);
        // Alone on a copy first, so that a refusal names this operation.
        await trial.fork().deleteParagraph({ part: { kind: 'headerFooter', partPath: story.partPath }, targetParagraphId: operation.id });
        deletions.add(story.partPath, operation.id);
      } else {
        const original = await trial.getStoryParagraphTextById(story.partPath, operation.id);
        if (original === null) throw new Error('story anchor disappeared');
        const hunks = textHunks(original, operation.revisedText);
        const sourceParagraph = findParagraphByBookmarkId(storyDom, operation.id);
        if (!sourceParagraph) throw new Error('story source paragraph disappeared');
        const sourceSpans = runSpans(sourceParagraph);
        assertStoryFieldRangesUntouched(sourceParagraph, operation.operationId, hunks);
        let previousEnd = -1;
        const retained = (operation.retainedFormatSpans ?? []).map((span) => {
          if (span.start < previousEnd || span.end <= span.start || span.end > operation.revisedText.length) {
            throw new DocxMarkdocError('AMBIGUOUS_RETAINED_FORMAT_SCOPE', `Operation ${operation.operationId} has an invalid retained-format span.`);
          }
          previousEnd = span.end;
          return mapRetainedSpan(operation.operationId, operation.id, span, hunks, sourceSpans, original);
        });
        assertStoryFieldRangesUntouched(sourceParagraph, operation.operationId, retained.map((span) => ({
          start: span.sourceStart, end: span.sourceEnd,
        })));
        for (const hunk of [...hunks].reverse()) {
          await trial.replaceTextAtRange({
            part: { kind: 'headerFooter', partPath: story.partPath },
            targetParagraphId: operation.id,
            start: hunk.start,
            end: hunk.end,
            replaceText: hunk.replacement,
          });
        }
        for (const span of [...retained].reverse()) {
          await trial.formatTextAtRange({
            part: { kind: 'headerFooter', partPath: story.partPath },
            targetParagraphId: operation.id,
            start: span.start,
            end: span.end,
            format: span.format,
          });
        }
      }
    } catch (error) {
      if (error instanceof DocxMarkdocError) throw error;
      throw new DocxMarkdocError('UNSUPPORTED_STORY_EDIT', `Operation ${operation.operationId} is unsafe in ${storyId}.`, { cause: (error as Error).message });
    }
  }
  await deletions.apply(trial);
  if (ir.operations.some((operation) => operationStory(operation))) {
    const trialZip = await DocxZip.load((await trial.toBuffer({ cleanBookmarks: false })).buffer);
    const editedPartPaths = new Set(ir.operations
      .map(operationStory)
      .filter((storyId): storyId is string => Boolean(storyId))
      .map((storyId) => storyById.get(storyId)!.partPath));
    for (const partPath of editedPartPaths) {
      const root = parseXml(await trialZip.readText(partPath)).documentElement;
      const sourceRoot = sourceStoryDocs.get(partPath)!.documentElement;
      const directParagraphCount = (element: Element): number => Array.from(element.childNodes)
        .filter((node) => node.nodeType === 1 && (node as Element).namespaceURI === OOXML.W_NS
          && (node as Element).localName === W.p).length;
      const lastBlock = (element: Element): string | undefined => Array.from(element.childNodes)
        .filter((node): node is Element => node.nodeType === 1 && (node as Element).namespaceURI === OOXML.W_NS
          && ['p', 'tbl', 'sdt', 'customXml', 'altChunk'].includes((node as Element).localName))
        .at(-1)?.localName;
      if ((directParagraphCount(sourceRoot) > 0 && directParagraphCount(root) === 0)
        || (lastBlock(sourceRoot) === W.p && lastBlock(root) !== W.p)) {
        throw new DocxMarkdocError('STORY_REQUIRES_PARAGRAPH', `Selected story ${partPath} would lose its final direct paragraph after edits.`);
      }
    }
  }
  return storyById;
}

type AttributedRange = {
  operationId: string;
  projection: 'source' | 'clean';
  startParagraphId: string;
  start: number;
  endParagraphId: string;
  end: number;
};

async function applyOperations(
  sourceBuffer: Buffer,
  ir: MarkdocEditIR,
  retainedSpans: ResolvedRetainedSpan[],
  stories: ReadonlyMap<string, SelectedStory>,
  ctx?: RevisionContext,
): Promise<{ buffer: Buffer; ranges: AttributedRange[]; firstRevisionIds: Array<[operationId: string, id: number]> }> {
  const document = await DocxDocument.load(sourceBuffer);
  const sourceZip = await DocxZip.load(sourceBuffer);
  const sourceStoryDocs = new Map<string, Document>();
  const ranges: AttributedRange[] = [];
  const firstRevisionIds: Array<[operationId: string, id: number]> = [];
  const deletions = new ParagraphDeletions();
  // Insertions consume source formatting before any authored source edits.
  // Keep relative insertion order stable within this explicit first phase.
  const executionPlan = [
    ...ir.operations.filter(isInsertOperation),
    ...ir.operations.filter((operation) => !isInsertOperation(operation)),
  ];
  for (const operation of executionPlan) {
    if (ctx) firstRevisionIds.push([operation.operationId, ctx.idState.nextId]);
    const storyId = operationStory(operation);
    if (storyId) {
      const story = stories.get(storyId);
      if (!story || isTableOperation(operation)) throw new DocxMarkdocError('UNDECLARED_STORY', `Operation ${operation.operationId} has no admitted story.`);
      let storyDom = sourceStoryDocs.get(story.partPath);
      if (!storyDom) {
        storyDom = parseXml(await sourceZip.readText(story.partPath));
        sourceStoryDocs.set(story.partPath, storyDom);
      }
      if (isInsertOperation(operation)) {
        const sourceId = operation.styleSourceId ?? operation.anchorId;
        const sourceParagraph = findParagraphByBookmarkId(storyDom, sourceId);
        if (!sourceParagraph) throw new DocxMarkdocError('STORY_ANCHOR_MISMATCH', `Story style source ${sourceId} is missing.`);
        const sourceText = await document.getStoryParagraphTextById(story.partPath, sourceId);
        if (sourceText === null) throw new DocxMarkdocError('STORY_ANCHOR_MISMATCH', `Story style source ${sourceId} is missing.`);
        const sourceSpans = runSpans(sourceParagraph);
        const signatures = new Set(sourceSpans.map((span) => span.signature));
        if (signatures.size > 1 && !operation.formatSource) {
          throw new DocxMarkdocError('MIXED_FORMATTING_REQUIRES_DETAIL', `Story insertion ${operation.operationId} requires format-source.`);
        }
        const templateRun = operation.formatSource
          ? uniqueSourceTemplate(sourceSpans, sourceText, operation.formatSource, sourceId)
          : sourceSpans[0]?.run;
        if ((operation.runFormat || operation.runFormatSpans?.length) && !templateRun) {
          throw new DocxMarkdocError('MIXED_FORMATTING_REQUIRES_DETAIL', `Story insertion ${operation.operationId} has no source run template.`);
        }
        if (operation.runFormat || operation.runFormatSpans?.length) {
          if (operation.revisedText.length === 0 || operation.revisedText.replace(/\r\n/gu, '\n').split(/\n{2,}/u).length !== 1) {
            throw new DocxMarkdocError('AMBIGUOUS_RUN_FORMAT_SCOPE', `Story insertion ${operation.operationId} requires one generated paragraph.`);
          }
          validateInlineRunFormatSpans(operation.operationId, [{
            start: 0, end: 0, replacement: operation.revisedText,
            revisedStart: 0, revisedEnd: operation.revisedText.length,
          }], operation.runFormatSpans ?? []);
        }
        const inserted = await document.insertParagraph({
          part: { kind: 'headerFooter', partPath: story.partPath },
          positionalAnchorNodeId: operation.anchorId,
          relativePosition: operation.kind === 'insert-before' ? 'BEFORE' : 'AFTER',
          newText: operation.revisedText,
          styleSourceId: operation.styleSourceId,
          runStyleSourceText: operation.formatSource,
        }, ctx);
        if (templateRun && (operation.runFormat || operation.runFormatSpans?.length)) {
          await document.replaceTextAtRange({
            part: { kind: 'headerFooter', partPath: story.partPath },
            targetParagraphId: inserted.newParagraphId,
            start: 0,
            end: operation.revisedText.length,
            replaceText: replacementPartsForHunk({
              start: 0, end: 0, replacement: operation.revisedText,
              revisedStart: 0, revisedEnd: operation.revisedText.length,
            }, templateRun, operation.runFormatSpans ?? [], operation.runFormat),
          }); // Untracked: this text is already inside the operation's insertion.
        }
      } else if (operation.kind === 'delete-source') {
        const sourceParagraph = findParagraphByBookmarkId(storyDom, operation.id);
        if (!sourceParagraph) throw new DocxMarkdocError('STORY_ANCHOR_MISMATCH', `Story paragraph ${operation.id} is missing.`);
        assertStoryParagraphDeletionPreservesProtectedContent(sourceParagraph, operation.operationId);
        if (ctx) await document.deleteParagraph({ part: { kind: 'headerFooter', partPath: story.partPath }, targetParagraphId: operation.id }, ctx);
        else deletions.add(story.partPath, operation.id);
      } else {
        const sourceParagraph = findParagraphByBookmarkId(storyDom, operation.id);
        if (!sourceParagraph) throw new DocxMarkdocError('STORY_ANCHOR_MISMATCH', `Story paragraph ${operation.id} is missing.`);
        const original = await document.getStoryParagraphTextById(story.partPath, operation.id);
        if (original === null) throw new DocxMarkdocError('STORY_ANCHOR_MISMATCH', `Story paragraph ${operation.id} is missing.`);
        const hunks = textHunks(original, operation.revisedText);
        const sourceSpans = runSpans(sourceParagraph);
        const storyRetained = (operation.retainedFormatSpans ?? []).map((span) =>
          mapRetainedSpan(operation.operationId, operation.id, span, hunks, sourceSpans, original));
        const formatted = operation.runFormat ? requireSingleGeneratedHunk(operation.operationId, hunks) : undefined;
        validateInlineRunFormatSpans(operation.operationId, hunks, operation.runFormatSpans ?? []);
        for (const hunk of [...hunks].reverse()) {
          const template = hunk.replacement.length === 0 ? undefined : templateForHunk(
            sourceSpans, hunk, original, operation.id,
            operation.kind === 'replace-source' ? operation.formatSource : undefined,
          );
          await document.replaceTextAtRange({
            part: { kind: 'headerFooter', partPath: story.partPath },
            targetParagraphId: operation.id,
            start: hunk.start,
            end: hunk.end,
            replaceText: template
              ? replacementPartsForHunk(hunk, template, operation.runFormatSpans ?? [], hunk === formatted ? operation.runFormat : undefined)
              : [],
            partFormatting: 'new',
          }, ctx);
        }
        for (const span of [...storyRetained].reverse()) {
          await document.formatTextAtRange({
            part: { kind: 'headerFooter', partPath: story.partPath },
            targetParagraphId: operation.id,
            start: span.start,
            end: span.end,
            format: span.format,
          }, ctx);
        }
      }
      continue;
    }
    if (operation.kind === 'insert-table-column') {
      const authored = applyTableColumn(document, operation).filter(paragraph => paragraph.text.length > 0);
      if (authored.length > 0) ranges.push({
        operationId: operation.operationId, projection: 'clean',
        startParagraphId: authored[0]!.id, start: 0,
        endParagraphId: authored.at(-1)!.id, end: authored.at(-1)!.text.length,
      });
      continue;
    }
    if (operation.kind === 'insert-table-rows') {
      const insertedCells: Array<{ id: string; text: string }> = [];
      let anchorId = operation.anchorId;
      for (const row of operation.rows) {
        const inserted = document.insertTableRow({
          positionalAnchorNodeId: anchorId,
          relativePosition: operation.relativePosition,
          cellTexts: row,
        }, ctx);
        insertedCells.push(...inserted.cellParagraphIds.map((id, index) => ({ id, text: row[index] ?? '' })));
        if (operation.relativePosition === 'AFTER') anchorId = inserted.cellParagraphIds[0]!;
      }
      const nonEmptyCells = insertedCells.filter((cell) => cell.text.length > 0);
      if (nonEmptyCells.length > 0) {
        ranges.push({
          operationId: operation.operationId,
          projection: 'clean',
          startParagraphId: nonEmptyCells[0]!.id,
          start: 0,
          endParagraphId: nonEmptyCells.at(-1)!.id,
          end: nonEmptyCells.at(-1)!.text.length,
        });
      }
      continue;
    }
    if (operation.kind === 'delete-table-row') {
      const anchorParagraph = document.getParagraphElementById(operation.anchorId);
      const row = nearestTableRow(anchorParagraph);
      if (!row) throw new DocxMarkdocError('UNSUPPORTED_EDIT_STRUCTURE', `Operation ${operation.operationId} does not target a table row.`);
      const rowParagraphs = Array.from(row.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'p'));
      const ids = rowParagraphs.map((paragraph) => getParagraphBookmarkId(paragraph)).filter((id): id is string => Boolean(id));
      if (ids.length === 0) throw new DocxMarkdocError('MISSING_ANCHOR', `Operation ${operation.operationId} row has no anchored paragraphs.`);
      const nonEmptyParagraphs = ids.map((id) => ({ id, text: document.getParagraphTextById(id) ?? '' }))
        .filter((paragraph) => paragraph.text.length > 0);
      if (nonEmptyParagraphs.length > 0) {
        ranges.push({
          operationId: operation.operationId,
          projection: 'source',
          startParagraphId: nonEmptyParagraphs[0]!.id,
          start: 0,
          endParagraphId: nonEmptyParagraphs.at(-1)!.id,
          end: nonEmptyParagraphs.at(-1)!.text.length,
        });
      }
      document.deleteTableRow({ targetParagraphId: operation.anchorId }, ctx);
      continue;
    }
    if (isInsertOperation(operation)) {
      const runStyleSourceText = insertionFormatSource(document, operation);
      const styleSource = document.getParagraphElementById(operation.styleSourceId ?? operation.anchorId);
      // Beside a content control, the inserted text is rewritten from an outside run so it never takes the control's formatting.
      const templateRun = operation.runFormat || operation.runFormatSpans?.length || (styleSource && hasContentControl(styleSource))
        ? insertionTemplate(document, operation)
        : undefined;
      const inserted = document.insertParagraph({
        positionalAnchorNodeId: operation.anchorId,
        relativePosition: operation.kind === 'insert-before' ? 'BEFORE' : 'AFTER',
        newText: operation.revisedText,
        styleSourceId: operation.styleSourceId,
        runStyleSourceText,
      }, ctx);
      const insertedTexts = operation.revisedText.replace(/\r\n/gu, '\n').split(/\n{2,}/u);
      ranges.push({
        operationId: operation.operationId,
        projection: 'clean',
        startParagraphId: inserted.newParagraphIds[0]!,
        start: 0,
        endParagraphId: inserted.newParagraphIds.at(-1)!,
        end: insertedTexts.at(-1)!.length,
      });
      if (templateRun && (operation.runFormat || operation.runFormatSpans?.length)) {
        // Untracked: this text is already inside the operation's insertion.
        document.replaceTextAtRange({
          targetParagraphId: inserted.newParagraphId,
          start: 0,
          end: operation.revisedText.length,
          replaceText: replacementPartsForHunk(
            { start: 0, end: 0, replacement: operation.revisedText, revisedStart: 0, revisedEnd: operation.revisedText.length },
            templateRun,
            operation.runFormatSpans ?? [],
            operation.runFormat,
          ),
        });
      } else if (templateRun) {
        // Give every inserted run the outside run's properties in place of whatever docx-core cloned.
        const templateProperties = Array.from(templateRun.childNodes).find((child): child is Element =>
          child.nodeType === 1 && (child as Element).localName === 'rPr');
        for (const paragraphId of inserted.newParagraphIds) {
          const paragraph = document.getParagraphElementById(paragraphId);
          for (const run of paragraph ? Array.from(paragraph.getElementsByTagNameNS(OOXML.W_NS, 'r')) as Element[] : []) {
            for (const child of Array.from(run.childNodes)) {
              if (child.nodeType === 1 && (child as Element).localName === 'rPr') run.removeChild(child);
            }
            if (templateProperties) run.insertBefore(templateProperties.cloneNode(true), run.firstChild);
          }
        }
      }
      continue;
    }
    const references = operation.kind === 'delete-source' ? [] : operation.originalCrossReferences ?? [];
    const paragraph = references.length === 0
      ? assertAdmittedStructure(document, operation.id)
      : document.getParagraphElementById(operation.id);
    if (!paragraph) throw new DocxMarkdocError('MISSING_ANCHOR', `Paragraph ${operation.id} was not found.`);
    const original = getParagraphText(paragraph);
    if (operation.kind === 'delete-source') {
      const control = paragraphContentControls(paragraph).controls[0];
      if (control) throw contentControlError('delete-paragraph', operation.operationId, operation.id, control);
      ranges.push({
        operationId: operation.operationId,
        projection: 'source',
        startParagraphId: operation.id,
        start: 0,
        endParagraphId: operation.id,
        end: original.length,
      });
      if (ctx) document.deleteParagraph({ targetParagraphId: operation.id }, ctx);
      else deletions.add(null, operation.id);
      continue;
    }
    // References keep their protected field ranges; ordinary body edits use
    // the same equivalent placement in preflight, application and rationale.
    const operationHunks = references.length > 0
      ? joinHunksAcrossSpaces(
        hunksAroundCrossReferences(original, operation.revisedText, references, operation.revisedCrossReferences ?? []), paragraph, original)
      : bodyTextHunks(original, operation.revisedText, paragraph, declaresFormatting(bodyFormatDeclaration(operation)));
    const generated = operationHunks.filter((hunk) => hunk.replacement.length > 0);
    if (generated.length > 0) {
      ranges.push({
        operationId: operation.operationId,
        projection: 'clean',
        startParagraphId: operation.id,
        start: generated[0]!.revisedStart,
        endParagraphId: operation.id,
        end: generated.at(-1)!.revisedEnd,
      });
    } else if (operationHunks.length > 0) {
      ranges.push({
        operationId: operation.operationId,
        projection: 'source',
        startParagraphId: operation.id,
        start: operationHunks[0]!.start,
        endParagraphId: operation.id,
        end: operationHunks.at(-1)!.end,
      });
    }
    if (references.length > 0) {
      replaceAroundCrossReferences(
        document,
        operation.id,
        paragraph,
        operationHunks,
        references,
        operation.revisedCrossReferences ?? [],
        original,
        operation.revisedText,
        operation.kind === 'replace-source' ? operation.formatSource : undefined,
        ctx,
      );
    } else {
      replacePreservingMixedFormatting(
        document,
        operation.id,
        paragraph,
        original,
        operationHunks,
        operation.kind === 'replace-source' ? operation.formatSource : undefined,
        operation.runFormat,
        operation.runFormatSpans,
        operation.operationId,
        ctx,
      );
    }
    const operationRetained = retainedSpans.filter((span) => span.operationId === operation.operationId);
    for (const span of [...operationRetained].reverse()) {
      try {
        document.formatTextAtRange({
          targetParagraphId: operation.id,
          start: span.start,
          end: span.end,
          format: span.format,
        }, ctx);
      } catch (error) {
        const cause = error as Error & { code?: string };
        if (cause.code === 'UNSUPPORTED_EDIT') {
          throw new DocxMarkdocError(
            'UNSUPPORTED_EDIT_STRUCTURE',
            `Operation ${operation.operationId} retain-format span intersects unsupported run content.`,
            { cause: cause.message },
          );
        }
        throw error;
      }
    }
    if (operationHunks.length === 0 && operationRetained.length > 0) {
      ranges.push({
        operationId: operation.operationId,
        projection: 'clean',
        startParagraphId: operation.id,
        start: operationRetained[0]!.start,
        endParagraphId: operation.id,
        end: operationRetained.at(-1)!.end,
      });
    }
  }
  await deletions.apply(document);
  return { buffer: (await document.toBuffer({ cleanBookmarks: false })).buffer, ranges, firstRevisionIds };
}

/**
 * The paragraphs to delete, by part. Where a bookmark goes depends on all the
 * paragraphs that are deleted together, so an untracked copy deletes them in
 * one call, after the other edits.
 */
class ParagraphDeletions {
  private readonly byPart = new Map<string | null, string[]>();

  add(partPath: string | null, paragraphId: string): void {
    this.byPart.set(partPath, [...this.byPart.get(partPath) ?? [], paragraphId]);
  }

  async apply(document: DocxDocument): Promise<void> {
    for (const [partPath, targetParagraphIds] of this.byPart) {
      await document.deleteParagraphs({
        part: partPath === null ? { kind: 'body' } : { kind: 'headerFooter', partPath }, targetParagraphIds,
      });
    }
  }
}

/** The tracked document, and the revisions that express each operation. */
type TrackedCompilation = {
  document: Buffer;
  revisionAttributions: RevisionAttribution[];
  /** Changes whole-document comparison could not write as revisions; direct edits have none. */
  unrepresentedChanges?: RevisionAttributionResult['unrepresentedChanges'];
};

type RevisionLocator = RevisionAttribution['startRevision'];

/**
 * The first and last revision each operation wrote around content, in document
 * order. Every operation takes its identifiers from one counter in turn, so an
 * operation's revisions are those numbered from its first to the next one's.
 * Row and paragraph-mark revisions hold no content a comment could cover. A
 * comment covers the text an operation added, or what it deleted if it added
 * nothing.
 */
async function operationRevisions(
  tracked: Buffer,
  firstRevisionIds: ReadonlyArray<[operationId: string, id: number]>,
  ranges: readonly AttributedRange[],
): Promise<RevisionAttribution[]> {
  const byOperation = new Map<string, RevisionAttribution>();
  const document = parseXml(await documentXml(tracked));
  for (const element of Array.from(document.getElementsByTagNameNS(OOXML.W_NS, '*')) as Element[]) {
    if (element.localName !== 'ins' && element.localName !== 'del') continue;
    if (['rPr', 'trPr'].includes((element.parentNode as Element).localName)) continue;
    const id = element.getAttributeNS(OOXML.W_NS, 'id') ?? '';
    const operationId = firstRevisionIds.filter(([, first]) => Number(id) >= first).at(-1)?.[0];
    const projection = ranges.find((range) => range.operationId === operationId)?.projection;
    if (operationId === undefined || element.localName !== (projection === 'source' ? 'del' : 'ins')) continue;
    const revision: RevisionLocator = { type: element.localName, id };
    byOperation.set(operationId, {
      operationId,
      startRevision: byOperation.get(operationId)?.startRevision ?? revision,
      endRevision: revision,
    });
  }
  return [...byOperation.values()];
}

async function preflightTableOperations(sourceBuffer: Buffer, ir: MarkdocEditIR): Promise<void> {
  const operations = ir.operations.filter(isTableOperation);
  if (operations.length === 0) return;
  const document = await DocxDocument.load(sourceBuffer);
  let activeOperation: TableOperation | undefined;
  try {
    for (const operation of operations) {
      activeOperation = operation;
      if (operation.kind === 'insert-table-column') {
        applyTableColumn(document, operation);
        continue;
      }
      if (operation.kind === 'delete-table-row') {
        document.deleteTableRow({ targetParagraphId: operation.anchorId });
        continue;
      }
      let anchorId = operation.anchorId;
      for (const row of operation.rows) {
        const inserted = document.insertTableRow({
          positionalAnchorNodeId: anchorId,
          relativePosition: operation.relativePosition,
          cellTexts: row,
        });
        if (operation.relativePosition === 'AFTER') anchorId = inserted.cellParagraphIds[0]!;
      }
    }
  } catch (error) {
    if (error instanceof DocxMarkdocError) throw error;
    const cause = error as Error & { code?: string; detail?: unknown };
    throw new DocxMarkdocError(
      activeOperation?.kind === 'insert-table-column' ? 'TABLE_COLUMN_PREFLIGHT_FAILED' : 'TABLE_ROW_PREFLIGHT_FAILED',
      `Table operation ${activeOperation?.operationId ?? '<unknown>'} failed structural preflight: ${cause.message}`,
      { operationId: activeOperation?.operationId, causeCode: cause.code, causeDetail: cause.detail },
    );
  }
}

type RationaleMaterialization = {
  range: AttributedRange;
  texts: string[];
};

type ResolvedCompilation = {
  author: string;
  date: Date;
  commentIdentity?: { author: string; initials: string };
  source: 'markdoc' | 'api' | 'cli' | 'default';
  externalRationalesFound: number;
  internalRationalesFound: number;
  externalCommentsIncluded: boolean;
  internalCommentsIncluded: boolean;
  warnings: string[];
};

function resolveCompilation(options: CompileOptions, ir: MarkdocEditIR): ResolvedCompilation {
  const profile = ir.compilation;
  const removedSelector: Exclude<'revisionGrouping', keyof CompileOptions> = 'revisionGrouping';
  if (Object.prototype.hasOwnProperty.call(options, removedSelector)) {
    throw new DocxMarkdocError('REVISION_GROUPING_REMOVED', 'revisionGrouping is no longer configurable; readable grouping is always applied.');
  }
  const date = options.date ?? (profile?.buildDate ? new Date(profile.buildDate) : new Date());
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new DocxMarkdocError('INVALID_BUILD_DATE', 'Compilation date must be a valid instant.');
  }
  const externalRationalesFound = ir.rationales.filter((rationale) => rationale.visibility === 'external-facing').length;
  const internalRationalesFound = ir.rationales.filter((rationale) => rationale.visibility === 'internal').length;
  const includeExternal = options.externalComments ?? profile?.externalComments !== 'omit';
  const includeInternal = options.dangerouslyIncludeInternalComments === true;
  const commentAuthor = options.rationaleComments?.author ?? profile?.commentAuthor;
  const commentInitials = options.rationaleComments?.initials ?? profile?.commentInitials;
  if ((includeExternal && externalRationalesFound > 0) || (includeInternal && internalRationalesFound > 0)) {
    if (typeof commentAuthor !== 'string' || commentAuthor.trim().length === 0
      || typeof commentInitials !== 'string' || commentInitials.trim().length === 0) {
      throw new DocxMarkdocError(
        'INVALID_RATIONALE_COMMENT_IDENTITY',
        'Included rationale comments require explicit non-empty comment author and initials.',
      );
    }
  }
  const hasApiConfiguration = options.author !== undefined
    || options.date !== undefined
    || options.rationaleComments !== undefined
    || options.externalComments !== undefined
    || options.dangerouslyIncludeInternalComments !== undefined;
  return {
    author: options.author ?? profile?.revisionAuthor ?? 'Markdoc',
    date,
    ...(commentAuthor && commentInitials ? { commentIdentity: { author: commentAuthor, initials: commentInitials } } : {}),
    source: options.configurationSource ?? (hasApiConfiguration ? 'api' : profile ? 'markdoc' : 'default'),
    externalRationalesFound,
    internalRationalesFound,
    externalCommentsIncluded: includeExternal && externalRationalesFound > 0,
    internalCommentsIncluded: includeInternal && internalRationalesFound > 0,
    warnings: !includeExternal && externalRationalesFound > 0
      ? [`${externalRationalesFound} external-facing rationale(s) were present but not included.`]
      : [],
  };
}

function rationaleMaterializations(config: ResolvedCompilation, ir: MarkdocEditIR): RationaleMaterialization[] {
  const selected = ir.rationales.filter((rationale) =>
    (rationale.visibility === 'external-facing' && config.externalCommentsIncluded)
    || (rationale.visibility === 'internal' && config.internalCommentsIncluded));
  if (selected.length > 0 && !config.commentIdentity) {
    throw new DocxMarkdocError(
      'INVALID_RATIONALE_COMMENT_IDENTITY',
      'Included rationale comments require explicit comment identity.',
    );
  }
  const grouped = new Map<string, string[]>();
  for (const rationale of selected) {
    grouped.set(rationale.operationId, [...(grouped.get(rationale.operationId) ?? []), rationale.text]);
  }
  return [...grouped].map(([operationId, texts]) => ({
    range: { operationId } as AttributedRange,
    texts,
  }));
}

/**
 * The certificate compares text and formatting. This also compares what has
 * neither: equations, notes, pictures, fields, controls and bookmarks. An edit
 * that leaves one behind, or moves it, is refused.
 */
async function assertDirectEditsReadBack(source: Buffer, clean: Buffer, tracked: Buffer): Promise<void> {
  const [sourceParts, intended, output] = await Promise.all([source, clean, tracked].map(readRevisionFidelityParts));
  try {
    assertRevisionFidelity({ source: sourceParts!, intended: intended!, output: output! });
  } catch (error) {
    if (!(error instanceof RevisionFidelityViolation)) throw error;
    throw new DocxMarkdocError('VERIFICATION_FAILED', 'The tracked changes do not read back as the source and the edited document.', {
      failures: error.failures,
    });
  }
}

export async function compileMarkdoc(
  sourceBuffer: Buffer,
  markdoc: string,
  options: CompileOptions = {},
): Promise<CompileResult> {
  const markdocWarnings: ValidationIssue[] = [];
  const ir = requireMarkdoc(markdoc, { onWarning: (warning) => markdocWarnings.push(warning) });
  const storyOperationIds = new Set(ir.operations.filter((operation) => operationStory(operation)).map((operation) => operation.operationId));
  const includeStoryExternalComments = options.externalComments ?? ir.compilation?.externalComments !== 'omit';
  const includeStoryInternalComments = options.dangerouslyIncludeInternalComments === true;
  for (const rationale of ir.rationales) {
    if (!storyOperationIds.has(rationale.operationId)) continue;
    if ((rationale.visibility === 'external-facing' && includeStoryExternalComments)
      || (rationale.visibility === 'internal' && includeStoryInternalComments)) {
      throw new DocxMarkdocError('STORY_COMMENT_UNSUPPORTED', `Rationale for side-story operation ${rationale.operationId} cannot materialize as a Word comment.`);
    }
  }
  for (const annotation of ir.annotations) {
    if (annotation.id.startsWith('rationale:')) continue;
    if (annotation.operationId && storyOperationIds.has(annotation.operationId)) {
      throw new DocxMarkdocError('STORY_COMMENT_UNSUPPORTED', `Annotation ${annotation.id} cannot target a side-story operation.`);
    }
  }
  const resolvedCompilation = resolveCompilation(options, ir);
  const materializations = rationaleMaterializations(resolvedCompilation, ir);
  const sourceHashMatches = sha256(sourceBuffer) === ir.source.sha256;
  if (!sourceHashMatches) throw new DocxMarkdocError('SOURCE_HASH_DRIFT', 'Source DOCX hash does not match canonical Markdoc.');
  const sourceRevisions = await revisionSnapshot(sourceBuffer);
  const sourceContainsRevisions = sourceRevisions.length > 0;
  // Import shows another author's pending insertion as ordinary text and leaves out a pending deletion. The before
  // text then does not tell the person editing that some of those words are not settled, or that others are waiting
  // to go, so an edit could rewrite someone else's change unseen.
  if (sourceContainsRevisions && ir.operations.length > 0) {
    throw new DocxMarkdocError(
      'EXISTING_REVISIONS_WITH_OPERATIVE_EDITS_UNSUPPORTED',
      'A source with existing revisions can only compile annotation-only changes.',
      { existingRevisionCount: sourceRevisions.length, operationIds: ir.operations.map((operation) => operation.operationId) },
    );
  }
  const sourceDocument = await DocxDocument.load(sourceBuffer);
  const storyById = await validateStoriesAgainstSource(ir, sourceBuffer);
  const { unsupported, structuralDiagnostics } = validateAgainstSource(ir, sourceDocument);
  const structuralErrors = structuralDiagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  if (structuralErrors.length > 0) {
    throw new DocxMarkdocError(
      'STRUCTURAL_VALIDATION_FAILED',
      'Resolved operations would create an unsafe document structure.',
      structuralErrors,
    );
  }
  const retainedSpans = validateRunFormatScopes(ir, sourceDocument);
  const declaredOperationIds = ir.operations.map((operation) => operation.operationId);
  const atomicPreflight = assessDraftCompleteness(ir, declaredOperationIds);
  const incompleteAtomicSets = atomicPreflight.changeSets.filter((set) => !set.complete);
  if (incompleteAtomicSets.length > 0) {
    throw new DocxMarkdocError(
      'INCOMPLETE_ATOMIC_CHANGE_SET',
      'Atomic change sets cannot be partially applied.',
      { changeSets: incompleteAtomicSets },
    );
  }
  await assertRewrittenAnnotationReferences(sourceDocument, ir);
  await preflightTableOperations(sourceBuffer, ir);
  const applied = await applyOperations(sourceBuffer, ir, retainedSpans, storyById);
  const clean = applied.buffer;
  const rangesByOperation = new Map(applied.ranges.map((range) => [range.operationId, range]));
  for (const item of materializations) {
    const range = rangesByOperation.get(item.range.operationId);
    if (!range) throw new DocxMarkdocError('RATIONALE_ANCHOR_UNAVAILABLE', `Operation ${item.range.operationId} has no attributable edit range.`);
    item.range = range;
  }
  const comparisonOptions: RevisionAttributionOptions = {
    // The message is reported back to the author compiling their own document.
    errorDetail: 'full',
    author: resolvedCompilation.author,
    date: resolvedCompilation.date,
    ...(options.maxParagraphs === undefined ? {} : { limits: { maxParagraphs: options.maxParagraphs } }),
    revisionAttributionRanges: materializations.map(({ range }) => ({
      operationId: range.operationId,
      side: range.projection === 'source' ? 'original' : 'revised',
      startParagraphId: range.startParagraphId,
      start: range.start,
      endParagraphId: range.endParagraphId,
      end: range.end,
    })),
    // The subpath compares with readable-whitespace grouping.
    // No finite refinement budget: dense rewrites must retain preservable
    // lexical and punctuation tokens. Readability-oriented whitespace bridging
    // remains valid where it coalesces an otherwise fragmented replacement
    // without changing either accept/reject character projection.
    // See https://github.com/UseJunior/safe-docx/issues/846 and pull/43.
  };
  let written: TrackedCompilation | undefined;
  try {
    if (ir.operations.some((operation) => operation.kind === 'insert-table-column')) {
      // docx-core has no tracked edit for a table column, so comparison still writes these.
      written = await compareWithRevisionAttribution(sourceBuffer, clean, comparisonOptions);
    } else if (ir.operations.length > 0) {
      const direct = await applyOperations(sourceBuffer, ir, retainedSpans, storyById, createRevisionContext({
        author: resolvedCompilation.author,
        date: resolvedCompilation.date,
        idState: inferStartingRevisionIdState(...await sourceDocument.getRevisionSeedDocuments()),
      }));
      await assertDirectEditsReadBack(sourceBuffer, clean, direct.buffer);
      written = {
        document: direct.buffer,
        revisionAttributions: await operationRevisions(direct.buffer, direct.firstRevisionIds, direct.ranges),
      };
    }
  } catch (error) {
    // A document too large to compare is that, not an attribution problem:
    // keep the typed refusal, its sizes and its remedy.
    if (materializations.length === 0 || error instanceof DocxMarkdocError
      || (error as { code?: unknown }).code === 'DOCUMENT_TOO_LARGE') throw error;
    throw new DocxMarkdocError(
      'RATIONALE_ANCHOR_AMBIGUOUS',
      'Selected rationale could not be mapped to one exact tracked edit range.',
      { cause: (error as Error).message },
    );
  }
  // A no-operation replay has no change to track. Preserve the exact
  // source package instead of needlessly reassembling relationship IDs and
  // turning package-normalization noise into a false formatting failure.
  if (written) written = { ...written, document: await projectContentControls(sourceBuffer, clean, written.document) };
  let tracked = written?.document ?? sourceBuffer;
  if (materializations.length > 0) {
    const identity = resolvedCompilation.commentIdentity!;
    try {
      const attributedByOperation = new Map(
        (written?.revisionAttributions ?? []).map((item) => [item.operationId, item]),
      );
      const comments = materializations.flatMap((item) => {
        const attributed = attributedByOperation.get(item.range.operationId);
        if (!attributed) {
          throw new Error(`operation ${item.range.operationId} has no exact tagged revision range`);
        }
        return item.texts.map((text) => ({
          startRevision: attributed.startRevision,
          endRevision: attributed.endRevision,
          text,
        }));
      });
      tracked = await addTrackedRangeComments(tracked, comments.map((item) => ({
        ...item,
        author: identity.author,
        initials: identity.initials,
        date: resolvedCompilation.date.toISOString(),
      })));
    } catch (error) {
      throw new DocxMarkdocError(
        'RATIONALE_ANCHOR_AMBIGUOUS',
        'Selected rationale could not be mapped to one exact tracked edit range.',
        { cause: (error as Error).message },
      );
    }
  }
  let annotationProjection: AnnotationProjectionResult = {
    buffer: tracked,
    profile: options.annotationPresentation ?? ir.compilation?.annotationPresentation ?? {},
    profileDigest: sha256(Buffer.from(JSON.stringify(options.annotationPresentation ?? ir.compilation?.annotationPresentation ?? {}))),
    dispositions: [],
    warnings: [],
  };
  if (ir.annotations.some((annotation) => !annotation.id.startsWith('rationale:'))) {
    annotationProjection = await projectAnnotations(tracked, ir, options.annotationPresentation ?? ir.compilation?.annotationPresentation);
    tracked = annotationProjection.buffer;
  }
  const trackedRevisions = await revisionSnapshot(tracked);
  const revisionPreservation = verifyRevisionPreservation(sourceRevisions, trackedRevisions);
  if (!revisionPreservation.preserved) {
    throw new DocxMarkdocError(
      'ANNOTATION_REVISION_TOPOLOGY_UNSUPPORTED',
      'Annotation projection would change existing revision XML, order, or story placement.',
      {
        sourceRevisionCount: sourceRevisions.length,
        projectedRevisionCount: trackedRevisions.length,
        missingRevisions: revisionPreservation.missing.slice(0, 8),
        duplicatedRevisions: revisionPreservation.duplicated.slice(0, 8),
      },
    );
  }
  const existingRevisionsPreserved = revisionPreservation.preserved;
  const retainedFormatting = certifyRetainedFormatting(await DocxDocument.load(tracked), retainedSpans);
  const acceptedDoc = await DocxDocument.load(tracked);
  const rejectedDoc = await DocxDocument.load(tracked);
  const [acceptResult, rejectResult] = await Promise.all([acceptedDoc.acceptChanges(), rejectedDoc.rejectChanges()]);
  // A source's own tracked changes take REF fields in and out with them, so each output projection is compared
  // with the same projection of the source.
  const sourceProjections = sourceContainsRevisions
    ? await Promise.all([DocxDocument.load(sourceBuffer), DocxDocument.load(sourceBuffer)]).then(async ([accepted, rejected]) => {
      await Promise.all([accepted.acceptChanges(), rejected.rejectChanges()]);
      return { accepted, rejected };
    })
    : { accepted: sourceDocument, rejected: sourceDocument };
  await verifyCrossReferenceOutput(sourceProjections, { accepted: acceptedDoc, rejected: rejectedDoc }, ir, annotationProjection.dispositions);
  const cleanDoc = await DocxDocument.load(clean);
  let sourceProjectionDocument = sourceDocument;
  let cleanProjectionDocument = cleanDoc;
  if (sourceContainsRevisions) {
    sourceProjectionDocument = await DocxDocument.load(sourceBuffer);
    cleanProjectionDocument = await DocxDocument.load(clean);
    await Promise.all([sourceProjectionDocument.rejectChanges(), cleanProjectionDocument.acceptChanges()]);
  }
  const sourceText = verificationText(sourceProjectionDocument);
  const rejectedText = verificationText(rejectedDoc);
  const cleanText = verificationText(cleanProjectionDocument);
  const acceptedText = verificationText(acceptedDoc);
  const completeness = assessDraftCompleteness(ir, declaredOperationIds, cleanText);
  const rejectAllEqualsSource = rejectedText === sourceText;
  const acceptAllEqualsClean = acceptedText === cleanText;
  const formattingProjection = await verifyFormattingProjections(sourceBuffer, clean, tracked, sourceContainsRevisions);
  const editedStoryIds = new Set(ir.operations.map(operationStory).filter((story): story is string => Boolean(story)));
  const editedStories = new Map([...storyById].filter(([id]) => editedStoryIds.has(id)));
  const unchangedPackagePartsPreserved = await unchangedPartsEqual(
    sourceBuffer, clean, new Set([...editedStories.values()].map((story) => story.partPath)),
  );
  let storyProjections: StoryProjectionReport[] | undefined;
  if (editedStories.size > 0) {
    const [acceptedBuffer, rejectedBuffer] = await Promise.all([
      acceptedDoc.toBuffer({ cleanBookmarks: false }).then((result) => result.buffer),
      rejectedDoc.toBuffer({ cleanBookmarks: false }).then((result) => result.buffer),
    ]);
    storyProjections = await verifyStoryProjections({
      source: sourceBuffer,
      clean,
      accepted: acceptedBuffer,
      rejected: rejectedBuffer,
      edited: editedStories,
      unrepresentedChanges: written?.unrepresentedChanges,
    });
  }
  let tableTopology: TableTopologyReport | undefined;
  if (ir.operations.some(isTableOperation)) {
    const [acceptedBuffer, rejectedBuffer] = await Promise.all([
      acceptedDoc.toBuffer({ cleanBookmarks: false }).then((result) => result.buffer),
      rejectedDoc.toBuffer({ cleanBookmarks: false }).then((result) => result.buffer),
    ]);
    const [sourceTables, rejectedTables, cleanTables, acceptedTables] = await Promise.all([
      normalizedTableTopology(sourceBuffer),
      normalizedTableTopology(rejectedBuffer),
      normalizedTableTopology(clean),
      normalizedTableTopology(acceptedBuffer),
    ]);
    const sourceRejectDiagnostics = topologyDiagnostics('source-reject', sourceTables, rejectedTables);
    const cleanAcceptDiagnostics = topologyDiagnostics('clean-accept', cleanTables, acceptedTables);
    const sourceRejectAllEqual = sourceRejectDiagnostics.length === 0;
    const cleanAcceptAllEqual = cleanAcceptDiagnostics.length === 0;
    const unresolvedRowRevisions = {
      accept: acceptResult.unresolvedRowRevisions,
      reject: rejectResult.unresolvedRowRevisions,
    };
    tableTopology = {
      sourceRejectAllEqual,
      cleanAcceptAllEqual,
      unresolvedRowRevisions,
      diagnostics: [...sourceRejectDiagnostics, ...cleanAcceptDiagnostics],
      passed: sourceRejectAllEqual && cleanAcceptAllEqual
        && unresolvedRowRevisions.accept === 0 && unresolvedRowRevisions.reject === 0,
    };
  }
  // Sources with revisions are restricted above to annotation-only builds, so
  // every replacement wrapper in their output predates this compilation. The
  // certificate records grouping introduced by this build, not the physical
  // grouping of preserved third-party revisions (the release verifier reports
  // that independent finished-OOXML evidence separately).
  const revisionGroupingEvidence = sourceContainsRevisions
    ? { coalescedSpaceTokens: 0, groupedChains: 0 }
    : emittedRevisionGrouping(await documentXml(tracked));
  const certificate: VerificationCertificate = {
    version: 1,
    sourceSha256Matches: sourceHashMatches,
    scaffoldComplete: true,
    paragraphFingerprintsMatch: true,
    operationsAppliedExactlyOnce: new Set(ir.operations.map((operation) => operation.operationId)).size === ir.operations.length,
    rejectAllEqualsSource,
    acceptAllEqualsClean,
    rejectAllFormattingEqualsSource: formattingProjection.rejectAllFormattingEqualsSource,
    acceptAllFormattingEqualsClean: formattingProjection.acceptAllFormattingEqualsClean,
    formattingProjections: formattingProjection.formattingProjections,
    unchangedPackagePartsPreserved,
    existingRevisionsPreserved,
    existingRevisionCount: sourceRevisions.length,
    projectedRevisionCount: trackedRevisions.length,
    unsupportedStructures: unsupported,
    appliedOperations: declaredOperationIds,
    retainedFormatting,
    revisionGrouping: {
      policy: 'readable-whitespace',
      source: 'default',
      ...revisionGroupingEvidence,
    },
    ...(storyProjections ? { storyProjections } : {}),
    ...(tableTopology ? { tableTopology } : {}),
    ...(markdocWarnings.length ? { markdocWarnings } : {}),
    commentRendering: {
      configurationSource: resolvedCompilation.source,
      buildDate: resolvedCompilation.date.toISOString(),
      revisionAuthor: resolvedCompilation.author,
      ...(resolvedCompilation.commentIdentity ? {
        commentAuthor: resolvedCompilation.commentIdentity.author,
        commentInitials: resolvedCompilation.commentIdentity.initials,
      } : {}),
      externalRationalesFound: resolvedCompilation.externalRationalesFound,
      internalRationalesFound: resolvedCompilation.internalRationalesFound,
      externalCommentsIncluded: resolvedCompilation.externalCommentsIncluded,
      internalCommentsIncluded: resolvedCompilation.internalCommentsIncluded,
      warnings: resolvedCompilation.warnings,
    },
    annotationRendering: {
      profile: annotationProjection.profile,
      profileDigest: annotationProjection.profileDigest,
      dispositions: annotationProjection.dispositions,
      warnings: annotationProjection.warnings,
    },
    projectionPassed: false,
    draftCompletenessPassed: completeness.passed,
    deliveryReady: false,
    completeness,
    passed: false,
  };
  certificate.projectionPassed = projectionChecksPassed(certificate);
  certificate.deliveryReady = certificate.projectionPassed && certificate.draftCompletenessPassed;
  certificate.passed = certificate.deliveryReady;
  const failedRetainedOperationIds = [...new Set(retainedFormatting.diagnostics
    .filter((diagnostic) => !retainedFormattingDiagnosticPassed(diagnostic))
    .map((diagnostic) => diagnostic.operationId))];
  if (!certificate.projectionPassed) throw new DocxMarkdocError(
    retainedSpans.length > 0 && !retainedFormatting.passed ? 'NON_COMMON_RETAINED_SCOPE' : 'VERIFICATION_FAILED',
    retainedSpans.length > 0 && !retainedFormatting.passed
      ? `Retained formatting could not be certified over text that both versions share for edits: ${failedRetainedOperationIds.join(', ')}.`
      : 'Strict replay verification failed.', {
    certificate,
    sourceText,
    rejectedText,
    cleanText,
    acceptedText,
  });
  return { clean, tracked, ir, certificate, structuralDiagnostics };
}

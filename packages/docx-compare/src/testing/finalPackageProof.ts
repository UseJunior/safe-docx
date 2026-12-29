/**
 * Final-package proof: checks the bytes `compareDocuments` actually returned,
 * not the intermediate main-story candidate the publication gate sees.
 *
 * The built-in publication gate (`tagged/pipeline.ts`) proves Accept/Reject
 * parity on the projected main story before header/footer and text-box
 * stories are spliced in, revision ids are renumbered package-wide and style
 * revisions are written. This helper runs
 * after all of that, on the returned package:
 *
 * 1. Accept All of the output must reproduce the revised document, and Reject
 *    All the original, story by story (body, every bound header/footer slot,
 *    note separators), under **both** acceptors: comparison's own
 *    (`acceptAllChanges`/`rejectAllChanges`) and docx-core's DOM acceptor
 *    (`acceptChanges`/`rejectChanges`), which Word-like consumers resemble.
 * 2. Every WordprocessingML story, style and numbering part validates against
 *    the Transitional schema, and the package wiring (content types,
 *    relationship targets, r:id resolution) is intact
 *    (`scripts/check_emitted_document_schema.mjs --all-parts`).
 * 3. No header or footer text differs without a word: where Accept All or
 *    Reject All shows other text there than the document it stands for, an
 *    entry of `unrepresentedChanges` gives both texts (#2124).
 *
 * Production-hardening plan item 0.4. Node-only (spawns xmllint through the
 * schema script).
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertRevisionFidelity,
  parseXml,
  readRevisionFidelityParts,
  RevisionFidelityViolation,
  serializeXml,
  type RevisionFidelityParts,
} from '@usejunior/docx-core';
import { acceptChanges, rejectChanges } from '@usejunior/docx-core/testing';
import type { CompareOptions, UnrepresentedChange } from '../compare-types.js';
import { DEFAULT_COMPARE_REVISION_GROUPING } from '../compare-types.js';
import { compareDocumentsAtomizer } from '../tagged/pipeline.js';
import { renameBookmarkTargetsInXml } from '../tagged/bookmarkProjectionCompatibility.js';
import { resolveEffectiveStoryBindings } from '../tagged/effectiveStoryBindings.js';
import { alignEvenAndOddHeaders } from '../tagged/evenAndOddHeadersAlignment.js';
import { stampSurvivingMarkProperties } from '../tagged/paragraphPropertyParity.js';
import { settingsXmlFromParts } from '../tagged/settingsPart.js';
import { parseDocumentXml, serializeToXml } from '../tagged/xmlToWmlElement.js';
import { normalizeVolatilePagerefCachesForComparison } from '../fieldComparisonSemantics.js';
import {
  acceptAllChanges,
  normalizeLayoutPreservingText,
  rejectAllChanges,
} from '../tagged/trackChangesAcceptorAst.js';

const SCHEMA_SCRIPT = fileURLToPath(new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url));

export type FinalPackageAcceptor = 'comparison' | 'core';

export interface FinalPackageProofOptions {
  /** Which acceptors to run. Default: both. */
  acceptors?: readonly FinalPackageAcceptor[];
  /**
   * Compare run and paragraph formatting under the core acceptor. Default
   * false: comparison already gates formatting separately, and enabling it
   * here is a discovery switch, not yet a contract.
   */
  checkFormatting?: boolean;
  /** Run the all-parts schema and package-integrity gate. Default true. */
  schema?: boolean;
  /**
   * The comparison's `unrepresentedChanges`. A header/footer slot listed there
   * carries the revised story untracked, so its Reject All cannot reproduce
   * the original: that mismatch is a reported limitation, not a proof
   * failure, and is permitted, but if its text differs the entry has to give
   * both texts. Every other slot must still match. The same
   * holds on Reject All for a note separator or a content control's changed
   * properties listed there.
   */
  unrepresentedChanges?: readonly UnrepresentedChange[];
  /**
   * Bookmarks the comparison renamed (generated name → source name), as
   * `compareForProof` collects them. With the map, Reject All is checked
   * with the source names restored, exactly like the `revisionFidelity`
   * option. Without it, names fall back to order-of-appearance canonical form.
   */
  bookmarkRenames?: ReadonlyMap<string, string>;
}

export interface FinalPackageProofFailure {
  check: `fidelity:${FinalPackageAcceptor}` | 'schema' | 'wording';
  detail: string;
}

/**
 * Header and footer slots whose text Accept All or Reject All of the output
 * gets wrong and no listed entry gives in words. Read with docx-core's
 * acceptor and plain `w:t` text, apart from the code that writes the entries.
 * The other text may be empty: that document may not have the section.
 */
function unlistedStoryWording(
  source: RevisionFidelityParts,
  intended: RevisionFidelityParts,
  output: RevisionFidelityParts,
  changes: readonly UnrepresentedChange[],
): string[] {
  const letters = (text: string): string => text.replace(/\s+/gu, '');
  const textsOf = (parts: RevisionFidelityParts, side: 'accept' | 'reject'): Map<string, string> => {
    const project = (xml: string): Document => {
      const document = parseXml(xml);
      if (side === 'accept') acceptChanges(document); else rejectChanges(document);
      return document;
    };
    const texts = new Map<string, string>();
    for (const { sectionOrdinal, kind, role, targetPath } of storyBindings(serializeXml(project(parts['word/document.xml']!)), parts)) {
      const xml = parts[targetPath];
      if (xml === undefined) continue;
      const story = project(xml);
      for (const fallback of Array.from(story.getElementsByTagName('mc:Fallback'))) fallback.parentNode?.removeChild(fallback);
      texts.set(`${sectionOrdinal}/${kind}/${role}`, letters(Array.from(story.getElementsByTagName('w:t'))
        .map((text) => text.textContent ?? '').join('')));
    }
    return texts;
  };
  const missing: string[] = [];
  for (const [side, input] of [['reject', source], ['accept', intended]] as const) {
    const expected = textsOf(input, side);
    const actual = textsOf(output, side);
    for (const key of new Set([...expected.keys(), ...actual.keys()])) {
      const [wanted, shown] = [expected.get(key) ?? '', actual.get(key) ?? ''];
      if (wanted === shown) continue;
      const [section, kind, role] = key.split('/');
      // A section that inherits the story is named by the entry of an earlier one.
      const listed = changes.some(({ scope, role: listedRole, sectionIndex, wording }) =>
        scope === kind && listedRole === role && sectionIndex <= Number(section) && wording !== undefined &&
        letters(side === 'reject' ? wording.original : wording.revised) === wanted &&
        ['', shown].includes(letters(side === 'reject' ? wording.revised : wording.original)));
      if (!listed) missing.push(`${side} ${key}: expected ${JSON.stringify(wanted)} actual ${JSON.stringify(shown)}`);
    }
  }
  return missing;
}

/**
 * Bookmark names are allocation: comparison may rename a bookmark to keep
 * names unique (the revision-fidelity option maps them back). A test-side
 * proof does not have that map, so each part's bookmark names are replaced by
 * their order of first appearance, everywhere they occur (bookmarkStart names
 * and the field instructions that cite them). A renaming that keeps structure
 * therefore matches; a moved, dropped or retargeted bookmark still does not.
 */
function canonicalBookmarkNames(xml: string): string {
  const names: string[] = [];
  for (const match of xml.matchAll(/<w:bookmarkStart\b[^>]*?\sw:name="([^"]*)"/gu)) {
    if (!names.includes(match[1]!)) names.push(match[1]!);
  }
  let canonical = xml;
  if (names.length > 0) {
    const ordinal = new Map(names.map((name, index) => [name, `sdx_bookmark_${index}`]));
    const escaped = names
      .slice()
      .sort((a, b) => b.length - a.length)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'));
    const pattern = new RegExp(`(?<![\\w])(${escaped.join('|')})(?![\\w])`, 'gu');
    canonical = xml.replace(pattern, (name) => ordinal.get(name) ?? name);
  }
  return canonical;
}

const HYPERLINK_PATTERN = /<w:hyperlink\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:hyperlink>)/gu;
const VISIBLE_INLINE_CONTENT = /<(?:w:r|w:fldSimple|w:smartTag|w:sdt|w:customXml|m:oMath|m:oMathPara)\b/u;

/**
 * Unwrap `w:hyperlink` elements with no run-level content. Projecting a
 * redline where both a link's text and its target changed leaves the old (or
 * new) hyperlink with nothing in it. The comparison's acceptor drops it, and
 * docx-core's does unless the link was empty before. An empty hyperlink shows nothing and
 * contributes no text, so the proof treats both as equal. Bookmarks or other
 * markers inside are kept (unwrapped), not deleted.
 */
function unwrapEmptyHyperlinks(xml: string): string {
  if (!xml.includes('<w:hyperlink')) return xml;
  return xml.replace(HYPERLINK_PATTERN, (whole, inner: string | undefined) =>
    inner !== undefined && VISIBLE_INLINE_CONTENT.test(inner) ? whole : inner ?? '');
}

/**
 * `xml` with the properties each merged paragraph has in Word: those of the
 * mark that survives. Both acceptors keep the first paragraph's instead. The
 * proof compares no paragraph properties, but it knows a contents entry, whose
 * page number is a live field and not text, by the paragraph's style. Read from
 * a removed paragraph, that style can make the same page number text on one
 * side only (seriesseedfi-sha-no-investors-2020-to-2021, #2017).
 */
function withSurvivingContentsStyles(xml: string, side: 'accept' | 'reject'): string {
  if (!/PAGEREF/iu.test(xml)) return xml;
  const root = parseDocumentXml(xml);
  return stampSurvivingMarkProperties(root, side) ? serializeToXml(root) : xml;
}

// Not `<w:sdtPr/>`: a match from there would run to a later control's end tag
// and take the text between them along.
const CONTROL_PROPERTIES_PATTERN = /<w:sdtPr\b[^>]*(?<!\/)>([\s\S]*?)<\/w:sdtPr>/gu;

/**
 * Empty the `w:sdtPr` of each content control whose changed properties the
 * comparison listed. No revision records `w:sdtPr`, so the redline carries the
 * revised properties and only Reject All may differ. A control is named by its
 * `w:id`; one listed without an id is not excused.
 */
function withoutListedControlProperties(xml: string, controlIds: ReadonlySet<string>): string {
  if (controlIds.size === 0) return xml;
  return xml.replace(CONTROL_PROPERTIES_PATTERN, (whole, inner: string) => {
    const id = /<w:id\b[^>]*?\sw:val="([^"]*)"/u.exec(inner)?.[1];
    return id !== undefined && controlIds.has(id) ? '<w:sdtPr/>' : whole;
  });
}

function normalizeForProof(
  xml: string,
  side: 'accept' | 'reject',
  renames: ReadonlyMap<string, string> | undefined,
  listedControlIds: ReadonlySet<string>,
): string {
  let normalized = side === 'reject' ? withoutListedControlProperties(xml, listedControlIds) : xml;
  if (renames) {
    if (side === 'reject' && renames.size > 0) normalized = renameBookmarkTargetsInXml(normalized, renames).xml;
  } else {
    normalized = canonicalBookmarkNames(normalized);
  }
  normalized = unwrapEmptyHyperlinks(normalized);
  return /PAGEREF/iu.test(normalized) ? normalizeVolatilePagerefCachesForComparison(normalized) : normalized;
}

/**
 * `section[i]/header|footer/role` keys of slots whose story the comparison
 * reported as unrepresented. A listed entry names one slot; every other slot
 * of the output that shows the same part carries the same untracked story,
 * so it is permitted too (entries are reported once per part).
 */
function unrepresentedSlotKeys(
  changes: readonly UnrepresentedChange[] | undefined,
  output: RevisionFidelityParts,
): Set<string> {
  const listed = new Set<string>();
  for (const change of changes ?? []) {
    if ((change.scope === 'header' || change.scope === 'footer') && change.sectionIndex !== undefined && change.role) {
      listed.add(`section[${change.sectionIndex}]/${change.scope}/${change.role}`);
    }
  }
  if (listed.size === 0) return listed;
  const keys = new Set(listed);
  const documentXml = output['word/document.xml'];
  if (!documentXml) return keys;
  for (const side of ['accept', 'reject'] as const) {
    const projected = side === 'accept' ? acceptAllChanges(documentXml) : rejectAllChanges(documentXml);
    const bindings = storyBindings(projected, output);
    const keyOf = (binding: (typeof bindings)[number]) => `section[${binding.sectionOrdinal}]/${binding.kind}/${binding.role}`;
    const listedParts = new Set(bindings.filter((binding) => listed.has(keyOf(binding))).map((binding) => binding.targetPath));
    for (const binding of bindings) if (listedParts.has(binding.targetPath)) keys.add(keyOf(binding));
  }
  return keys;
}

function storyBindings(documentXml: string, parts: RevisionFidelityParts) {
  return resolveEffectiveStoryBindings({
    documentXml,
    relationshipsXml: parts['word/_rels/document.xml.rels'],
    settingsXml: settingsXmlFromParts(parts),
  }).slots.flatMap((slot) => (slot.targetPath ? [{ ...slot, targetPath: slot.targetPath }] : []));
}

/**
 * A blank continuation notice on one side and none on the other. Word writes
 * the blank entry when it saves; it shows a reader nothing, and the
 * comparison does not list it (#2011). Only Reject All may differ this way,
 * since the redline carries the revised document's entries.
 */
function onlyBlankNotice(failure: RevisionFidelityViolation['failures'][number]): boolean {
  if (failure.side !== 'reject' || !failure.part.endsWith('#continuationNotice')) return false;
  const sides = [JSON.stringify(failure.expected), JSON.stringify(failure.actual)];
  return sides.includes('{"missing":true}') && sides.includes('[["p",[]]]');
}

function describeViolation(error: unknown, permitted: ReadonlySet<string>): string | undefined {
  if (error instanceof RevisionFidelityViolation) {
    const remaining = error.failures.filter((failure) =>
      !permitted.has(failure.part) && !permitted.has(`${failure.side} ${failure.part}`) && !onlyBlankNotice(failure));
    if (remaining.length === 0) return undefined;
    return remaining
      .map((failure) => `${failure.side} ${failure.part} ${failure.location}: expected ${JSON.stringify(failure.expected)} actual ${JSON.stringify(failure.actual)}`)
      .join('\n');
  }
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** Run the all-parts schema gate on one package; returns the gate output on failure. */
export async function finalPackageSchemaFailure(output: Uint8Array): Promise<string | undefined> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-final-proof-'));
  try {
    const path = join(directory, 'compared.docx');
    await writeFile(path, output);
    const result = spawnSync(process.execPath, [SCHEMA_SCRIPT, '--all-parts', path], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status === 0) return undefined;
    return `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() || `schema gate exited ${result.status}`;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Every final-package proof failure for one comparison. An empty array means
 * the returned bytes passed every enabled check.
 */
export async function finalPackageProofFailures(
  original: Uint8Array,
  revised: Uint8Array,
  output: Uint8Array,
  options: FinalPackageProofOptions = {},
): Promise<FinalPackageProofFailure[]> {
  const acceptors = options.acceptors ?? ['comparison', 'core'];
  const failures: FinalPackageProofFailure[] = [];
  // The redline carries w:evenAndOddHeaders on when either input has it on
  // (#1665), so each projection is held to its source read under that switch.
  const aligned = await alignEvenAndOddHeaders(Buffer.from(original), Buffer.from(revised));
  const [source, intended, result] = await Promise.all([
    readRevisionFidelityParts(aligned.original),
    readRevisionFidelityParts(aligned.revised),
    readRevisionFidelityParts(output),
  ]);
  const permitted = unrepresentedSlotKeys(options.unrepresentedChanges, result);
  // A listed note separator (#2011), by the key the fidelity check gives it.
  // Only Reject All may differ there: Accept All must still show the revised one.
  for (const { noteSeparator } of options.unrepresentedChanges ?? []) {
    if (noteSeparator) permitted.add(`reject ${noteSeparator.partPath}#${noteSeparator.type}`);
  }
  const listedControlIds = new Set((options.unrepresentedChanges ?? []).flatMap(({ kind, contentControl }) =>
    kind === 'changed' && contentControl?.element === 'sdtPr' && contentControl.id !== undefined ? [contentControl.id] : []));
  for (const acceptor of acceptors) {
    const checkFormatting = acceptor === 'core' && (options.checkFormatting ?? false);
    try {
      assertRevisionFidelity({ source, intended, output: result }, {
        project: (xml, side) => {
          const read = checkFormatting ? xml : withSurvivingContentsStyles(xml, side);
          if (acceptor === 'comparison') return side === 'accept' ? acceptAllChanges(read) : rejectAllChanges(read);
          const document = parseXml(read);
          if (side === 'accept') acceptChanges(document); else rejectChanges(document);
          return serializeXml(document);
        },
        checkFormatting,
        checkAnchors: false,
        normalizeXml: (xml, side) => normalizeForProof(xml, side, options.bookmarkRenames, listedControlIds),
        normalizeText: normalizeLayoutPreservingText,
        resolveStoryBindings: storyBindings,
      });
    } catch (error) {
      const detail = describeViolation(error, permitted);
      if (detail !== undefined) failures.push({ check: `fidelity:${acceptor}`, detail });
    }
  }
  const unlisted = unlistedStoryWording(source, intended, result, options.unrepresentedChanges ?? []);
  if (unlisted.length > 0) failures.push({ check: 'wording', detail: unlisted.join('\n') });
  if (options.schema ?? true) {
    const schema = await finalPackageSchemaFailure(output);
    if (schema) failures.push({ check: 'schema', detail: schema });
  }
  return failures;
}

/**
 * Run a comparison the way `compareDocuments` does for a non-null `date`
 * (the bytes are the same), and also collect the bookmark renames the proof
 * needs. `date: null` is not supported here: its placeholder-date pass is a
 * separate rewrite with its own tests.
 */
export async function compareForProof(
  original: Uint8Array,
  revised: Uint8Array,
  options: Omit<CompareOptions, 'date' | 'revisionFidelity'> & { date?: Date } = {},
) {
  const bookmarkRenames = new Map<string, string>();
  const result = await compareDocumentsAtomizer(original as Buffer, revised as Buffer, {
    author: options.author,
    date: options.date,
    limits: options.limits,
    onOriginalBookmarkRenames: (renames) => {
      for (const [source, generated] of renames) bookmarkRenames.set(generated, source);
    },
    formatDetection: options.ignoreFormatting === undefined ? undefined : { detectFormatChanges: !options.ignoreFormatting },
    moveDetection: options.detectMoves === undefined ? undefined : { detectMoves: options.detectMoves },
    revisionGrouping: options.revisionGrouping ?? DEFAULT_COMPARE_REVISION_GROUPING,
  });
  return { result, bookmarkRenames };
}

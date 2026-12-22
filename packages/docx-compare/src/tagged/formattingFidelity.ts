/**
 * Formatting-Fidelity Comparison Check
 *
 * Deterministic, in-engine measurement of formatting divergence between two
 * word/document.xml views (e.g. inplace candidate vs rebuild candidate, or
 * candidate vs expected). Both existing safety oracles are formatting-blind:
 * the round-trip oracle compares text projections and the LibreOffice
 * oracle's paragraphShape() records only paragraph count + visible-text
 * presence — so rebuild mode's formatting loss passes every current gate
 * silently. This module quantifies that loss and gates inplace fixes.
 *
 * Alignment strategy: paragraphs are aligned by their visible text content
 * (LCS over paragraph texts), then run formatting is compared character by
 * character within each aligned pair. Comparing per character — not per run —
 * makes the check agnostic to run splits, which rebuild and inplace
 * legitimately produce differently. Content divergence is the text oracle's
 * job and is reported separately as alignment coverage, not folded into the
 * formatting tallies.
 *
 * LibreOffice is deliberately not involved: it rewrites formatting on
 * load/save (adds default w:pPr/w:rPr), so it cannot serve as a formatting
 * oracle. This comparison runs entirely over our own emitted XML.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/363
 */

import { parseDocumentXml } from './xmlToWmlElement.js';
import {
  isEmptiedContainerPlaceholder,
  markWholeTrackedContainers,
} from './emptiedBlockContainers.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { childElements, findChildByTagName, projectSymbolRun } from '@usejunior/docx-core';
import { RUN_PROPERTY_FRIENDLY_NAMES } from '@usejunior/docx-core';
import { PARAGRAPH_PROPERTY_FRIENDLY_NAMES } from '../propertyNaming.js';
import {
  extractRoundTripParagraphTopology,
  normalizeVolatilePagerefCachesForComparison,
} from '../fieldComparisonSemantics.js';
import {
  finalParagraphMarkResolvesAway,
  isMarkedFinalMarkMerge,
  isMarkedTerminalResidue,
  projectWithSurvivingMarkProperties,
} from './paragraphPropertyParity.js';
import {
  inheritStoryReferences,
  STORY_ROLES,
  type StoryKind,
  type StoryRole,
} from './effectiveStoryBindings.js';

// =============================================================================
// Report types
// =============================================================================

export type FormattingScope = 'run' | 'paragraph' | 'table' | 'section';

export type FormattingDivergenceKind = 'added' | 'removed' | 'changed';

export interface FormattingDivergence {
  scope: FormattingScope;
  /** Friendly property name when known (e.g. "bold"), else the OOXML tag. */
  property: string;
  /** "added"/"removed" are relative to the expected view. */
  kind: FormattingDivergenceKind;
  /** Canonical serialization of the property in the expected view. */
  expectedValue: string | null;
  /** Canonical serialization of the property in the actual view. */
  actualValue: string | null;
  /**
   * Document-order paragraph index in the expected view, or -1 for
   * section-scope divergences (section breaks are aligned by index, not
   * anchored to a paragraph).
   */
  paragraphIndex: number;
  /** Aligned text the divergence applies to (truncated). */
  textSample: string;
  /** Zero-based document-order section ordinal for section-scope divergences. */
  sectionIndex?: number;
}

export interface FormattingDimensionTally {
  /** Units compared: chars (run), paragraphs (paragraph/table), section breaks (section). */
  compared: number;
  divergent: number;
  /** (compared - divergent) / compared; 1 when nothing was compared. */
  score: number;
}

export interface FormattingFidelityReport {
  /**
   * Alignment coverage × mean of the dimension scores that compared at
   * least one unit. Exactly 1.0 iff content aligned fully and no formatting
   * diverged, so the score doubles as an exact-preservation gate.
   */
  score: number;
  /** Character-weighted w:rPr comparison over aligned paragraph text. */
  runFormatting: FormattingDimensionTally;
  /** Per-paragraph w:pPr comparison (w:sectPr handled by the section dimension). */
  paragraphFormatting: FormattingDimensionTally;
  /** Per-paragraph w:tblPr/w:trPr/w:tcPr chain comparison for paragraphs inside tables. */
  tableFormatting: FormattingDimensionTally;
  /**
   * Per-section-break w:sectPr comparison, aligned by document-order index.
   * Header/footer references compare by the part each section shows after
   * inheritance, not by the literal reference elements.
   */
  sectionFormatting: FormattingDimensionTally;
  /** Paragraphs whose text could not be content-aligned (content divergence, not formatting). */
  unalignedExpectedParagraphs: number;
  unalignedActualParagraphs: number;
  divergences: FormattingDivergence[];
}

// =============================================================================
// Canonical property keys
// =============================================================================

/**
 * Revision-tracking elements excluded from canonicalization at every depth.
 * Two views that differ only in tracked-change provenance markup carry the
 * same formatting.
 */
const REVISION_PROPERTY_TAGS = new Set([
  'w:rPrChange',
  'w:pPrChange',
  'w:tblPrChange',
  'w:trPrChange',
  'w:tcPrChange',
  'w:sectPrChange',
  'w:ins',
  'w:del',
  'w:cellIns',
  'w:cellDel',
  'w:cellMerge',
]);

/** w:sectPr inside w:pPr is a section break — owned by the section dimension. */
const PPR_EXCLUDED_TAGS = new Set([...REVISION_PROPERTY_TAGS, 'w:sectPr']);

/**
 * Canonical serialization: sorted attributes, children sorted by their own
 * canonical form, revision markup dropped. A comparison key, not output XML —
 * sorting trades element-order semantics for emitter-order independence.
 * Namespace declarations (`xmlns`, `xmlns:*`) are skipped: they record where
 * a prefix is bound, not formatting, and emitters legitimately declare the
 * same binding at different depths (inline vs inherited from the root).
 * Explicit portrait and omitted orientation have the same page-size semantics.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.6.13
 */
function canonicalizeElement(el: Element): string {
  const attrs: string[] = [];
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i]!;
    if (attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) continue;
    if (el.namespaceURI === 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
      && el.localName === 'pgSz' && attr.namespaceURI === el.namespaceURI
      && attr.localName === 'orient' && attr.value === 'portrait') continue;
    // Values as written, prefix lists included: operands may be detached copies, which resolve prefixes differently (#1980).
    attrs.push(`${attr.name}="${attr.value}"`);
  }
  attrs.sort();
  const attrPart = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';

  const children = childElements(el)
    .filter((child) => !REVISION_PROPERTY_TAGS.has(child.tagName))
    .map(canonicalizeElement)
    .sort();
  if (children.length === 0) {
    const text = (el.textContent ?? '').trim();
    return text.length > 0
      ? `<${el.tagName}${attrPart}>${text}</${el.tagName}>`
      : `<${el.tagName}${attrPart}/>`;
  }
  return `<${el.tagName}${attrPart}>${children.join('')}</${el.tagName}>`;
}

/**
 * Canonical identity string for a paragraph's `w:pPr`, for use in atom
 * identity. Serialization topology is erased — namespace declarations,
 * inter-element whitespace, child order, attributes on the `w:pPr` itself
 * (OOXML `CT_PPrBase` permits none, so only namespace declarations or
 * non-conforming noise ever appear there), direct `w:pStyle`, and a bare or revision-only
 * `w:pPr` versus an absent one — while substantive children remain
 * identity-distinguishing. Direct style is excluded so an empty paragraph can
 * align and the comparison layer can represent the difference as one native
 * `w:pPrChange`.
 *
 * `w:sectPr` participates as a PRESENCE marker only. A section break's
 * existence is document topology: letting a section-break paragraph
 * compare equal to a plain empty paragraph makes reconstruction mode
 * decide whether the section survives. Its content is not identity: the
 * section's properties (page geometry, header/footer bindings via
 * package-local r:ids) belong to the section dimension — the same split
 * {@link PPR_EXCLUDED_TAGS} draws for the paragraph-formatting dimension —
 * and two documents routinely express an equivalent section break through
 * different relationship ids, so content-sensitive identity would turn
 * every both-sided section break into a delete+insert pair whose cloned
 * original r:ids cannot resolve in revised-based output.
 *
 * Revision-tracking subtrees and a `w:rPr` left empty after their removal
 * are provenance, not content.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/678
 * @see https://github.com/UseJunior/safe-docx/issues/679
 */
export function canonicalizeParagraphPropertiesForIdentity(
  pPr: Element | null | undefined,
): string {
  if (!pPr) return '<w:pPr/>';
  const children = childElements(pPr)
    .filter((child) =>
      !REVISION_PROPERTY_TAGS.has(child.tagName) && child.tagName !== 'w:pStyle')
    .map((child) => (child.tagName === 'w:sectPr' ? '<w:sectPr/>' : canonicalizeElement(child)))
    .filter((canonical) => canonical !== '<w:rPr/>')
    .sort();
  if (children.length === 0) return '<w:pPr/>';
  return `<w:pPr>${children.join('')}</w:pPr>`;
}

/**
 * Map of property tag → canonical serialization for the direct children of a
 * property container (w:rPr, w:pPr, w:tcPr, ...). Repeated tags are merged
 * into one sorted entry. An absent container equals an empty one.
 */
function propertyMap(
  container: Element | null,
  excludedTags: ReadonlySet<string>,
): Map<string, string> {
  const collected = new Map<string, string[]>();
  if (container) {
    for (const child of childElements(container)) {
      if (excludedTags.has(child.tagName)) continue;
      const existing = collected.get(child.tagName);
      if (existing) existing.push(canonicalizeElement(child));
      else collected.set(child.tagName, [canonicalizeElement(child)]);
    }
  }
  const merged = new Map<string, string>();
  for (const [tag, values] of collected) {
    merged.set(tag, values.sort().join(''));
  }
  return merged;
}

function containerKey(props: Map<string, string>): string {
  return [...props.keys()]
    .sort()
    .map((tag) => props.get(tag)!)
    .join('');
}

interface PropertyDiff {
  property: string;
  kind: FormattingDivergenceKind;
  expectedValue: string | null;
  actualValue: string | null;
}

function diffPropertyMaps(
  expected: Map<string, string>,
  actual: Map<string, string>,
  friendlyNames: Record<string, string>,
): PropertyDiff[] {
  const diffs: PropertyDiff[] = [];
  const allTags = [...new Set([...expected.keys(), ...actual.keys()])].sort();
  for (const tag of allTags) {
    const expectedValue = expected.get(tag);
    const actualValue = actual.get(tag);
    if (expectedValue === actualValue) continue;
    diffs.push({
      property: friendlyNames[tag] ?? tag,
      kind:
        expectedValue === undefined
          ? 'added'
          : actualValue === undefined
            ? 'removed'
            : 'changed',
      expectedValue: expectedValue ?? null,
      actualValue: actualValue ?? null,
    });
  }
  return diffs;
}

// =============================================================================
// Paragraph unit extraction
// =============================================================================

interface TableChainLevel {
  tblPr: Element | null;
  trPr: Element | null;
  tcPr: Element | null;
}

interface ParagraphUnit {
  /** Document-order index of this paragraph within its view. */
  index: number;
  /**
   * Visible text: concatenated w:t + w:delText character content, with each
   * w:sym resolved to the codepoint it stands for (as the text gate does).
   */
  text: string;
  /** Canonical formatting key per character of `text`. */
  charRPrKeys: string[];
  /** The property map each character's key was derived from (for divergence detail). */
  charRPrElements: Map<string, string>[];
  pPrProps: Map<string, string>;
  pPrKey: string;
  /** Enclosing table property chain, outermost table first; empty outside tables. */
  tableChain: TableChainLevel[];
  tableKey: string;
  /** Tagged as part of a merge into its story's last paragraph mark (see `isMarkedFinalMarkMerge`). */
  finalMarkMerge: boolean;
}

function tableLevelKey(level: TableChainLevel): string {
  return [
    containerKey(propertyMap(level.tblPr, REVISION_PROPERTY_TAGS)),
    containerKey(propertyMap(level.trPr, REVISION_PROPERTY_TAGS)),
    containerKey(propertyMap(level.tcPr, REVISION_PROPERTY_TAGS)),
  ].join('§');
}

/** Synthetic property naming the font a symbol glyph is drawn from. */
const SYMBOL_FONT_PROPERTY = 'symbolFont';
/** Synthetic property holding a symbol run's `w:rFonts` other than the glyph font. */
const SYMBOL_RESIDUAL_FONTS_PROPERTY = 'symbolResidualFonts';

/**
 * The private-use block a symbol font's glyphs are addressed in: Word writes
 * `w:sym/@w:char` there (F020-F0FF), and the literal spelling of the same
 * glyph puts that codepoint in `w:t` under the symbol font.
 */
const SYMBOL_FONT_CODEPOINT = /[\uF000-\uF0FF]/u;

function isSymbolFontCodepoint(char: string): boolean {
  const code = char.charCodeAt(0);
  return code >= 0xf000 && code <= 0xf0ff;
}

/**
 * The formatting identity of a symbol glyph (#799): the run's properties with
 * `w:rFonts` replaced by the font the glyph is drawn from. For `w:sym` that is
 * `@w:font`; for the literal spelling it is the run's `w:rFonts` (`w:ascii`,
 * then `w:hAnsi`), so the two legal spellings of one glyph agree and a
 * changed symbol font is a formatting divergence. The text identity stays
 * the bare codepoint, font-blind, as the round-trip gate needs (#793).
 *
 * The rest of `w:rFonts` is kept as a residual: every attribute whose value
 * is not the glyph font itself (a `w:hAnsi` repeating `w:ascii` drops out, so
 * the two spellings still agree), so a change to, say, `w:hAnsiTheme` on the
 * same run is still a divergence.
 */
function symbolProperties(runProps: Map<string, string>, rPr: Element | null, font: string | null): Map<string, string> {
  const props = new Map(runProps);
  props.delete('w:rFonts');
  props.set(SYMBOL_FONT_PROPERTY, font ?? '');
  const rFonts = rPr ? findChildByTagName(rPr, 'w:rFonts') : null;
  const residual = rFonts
    ? Array.from(rFonts.attributes)
      .filter((attribute) => attribute.value !== font)
      .map((attribute) => `${attribute.name}=${attribute.value}`)
      .sort()
    : [];
  if (residual.length > 0) props.set(SYMBOL_RESIDUAL_FONTS_PROPERTY, residual.join(';'));
  return props;
}

function literalSymbolFont(rPr: Element | null): string | null {
  const rFonts = rPr ? findChildByTagName(rPr, 'w:rFonts') : null;
  if (!rFonts) return null;
  return rFonts.getAttribute('w:ascii') || rFonts.getAttribute('w:hAnsi') || null;
}

interface RunFormatting {
  rPr: Element | null;
  props: Map<string, string>;
  key: string;
  /** Lazily built identity for symbol-font characters of a literal run. */
  literalSymbol?: { props: Map<string, string>; key: string };
}

const NO_RUN_FORMATTING: RunFormatting = { rPr: null, props: new Map(), key: '' };

function pushCharacters(unit: ParagraphUnit, text: string, props: Map<string, string>, key: string): void {
  unit.text += text;
  for (let i = 0; i < text.length; i++) {
    unit.charRPrKeys.push(key);
    unit.charRPrElements.push(props);
  }
}

function collectRunText(
  el: Element,
  run: RunFormatting,
  unit: ParagraphUnit,
): void {
  for (const child of childElements(el)) {
    if (child.tagName === 'w:pPr') continue;
    if (child.tagName === 'w:r') {
      const rPr = findChildByTagName(child, 'w:rPr');
      const props = propertyMap(rPr, REVISION_PROPERTY_TAGS);
      collectRunText(child, { rPr, props, key: containerKey(props) }, unit);
      continue;
    }
    if (child.tagName === 'w:t' || child.tagName === 'w:delText') {
      const text = child.textContent ?? '';
      if (!SYMBOL_FONT_CODEPOINT.test(text)) {
        pushCharacters(unit, text, run.props, run.key);
        continue;
      }
      for (const char of text) {
        if (isSymbolFontCodepoint(char)) {
          run.literalSymbol ??= (() => {
            const props = symbolProperties(run.props, run.rPr, literalSymbolFont(run.rPr));
            return { props, key: containerKey(props) };
          })();
          pushCharacters(unit, char, run.literalSymbol.props, run.literalSymbol.key);
        } else {
          pushCharacters(unit, char, run.props, run.key);
        }
      }
      continue;
    }
    const symbol = projectSymbolRun(child);
    if (symbol !== undefined) {
      const props = symbolProperties(run.props, run.rPr, child.getAttribute('w:font') || null);
      pushCharacters(unit, symbol, props, containerKey(props));
      continue;
    }
    // Recurse through revision wrappers, hyperlinks, smart tags, sdt, ...
    collectRunText(child, run, unit);
  }
}

function buildParagraphUnit(
  paragraph: Element,
  chain: TableChainLevel[],
  index: number,
): ParagraphUnit {
  const pPr = findChildByTagName(paragraph, 'w:pPr');
  const pPrProps = propertyMap(pPr, PPR_EXCLUDED_TAGS);
  const unit: ParagraphUnit = {
    index,
    text: '',
    charRPrKeys: [],
    charRPrElements: [],
    pPrProps,
    pPrKey: containerKey(pPrProps),
    tableChain: chain,
    tableKey: chain.map(tableLevelKey).join('|'),
    finalMarkMerge: isMarkedFinalMarkMerge(paragraph),
  };
  collectRunText(paragraph, NO_RUN_FORMATTING, unit);
  return unit;
}

/**
 * Map the measurement's filtered paragraphs back to the original story,
 * including blank lines. `xml` is a source projection, which is never marked
 * by `markWholeTrackedContainers`, so it has no emptied-container placeholder
 * to leave out (#1953).
 */
export function formattingLocations(xml: string) {
  const root = parseDocumentXml(normalizeVolatilePagerefCachesForComparison(xml));
  const measured: Element[] = [];
  collectParagraphUnits(root, [], [], undefined, measured, true);
  const locations = new Map<Element, { paragraphIndex: number; sectionIndex: number }>();
  const topology = [];
  let sectionIndex = 0;
  for (const paragraph of Array.from(root.getElementsByTagName('w:p'))) {
    let parent = paragraph.parentNode;
    while (parent && parent !== root && parent.nodeName !== 'w:txbxContent') parent = parent.parentNode;
    if (parent !== root) continue;
    const location = { paragraphIndex: locations.size, sectionIndex };
    locations.set(paragraph, location);
    topology.push(location);
    const properties = findChildByTagName(paragraph, 'w:pPr');
    if (properties && findChildByTagName(properties, 'w:sectPr')) sectionIndex++;
  }
  return { measured: measured.map((paragraph) => locations.get(paragraph)), topology };
}

function collectParagraphUnits(
  container: Element,
  chain: TableChainLevel[],
  out: ParagraphUnit[],
  skip?: Element,
  locations?: Element[],
  includeEmpty = false,
  emptiedMarker?: string,
): void {
  for (const child of childElements(container)) {
    if (child === skip) continue;
    if (child.tagName === 'w:p') {
      const unit = buildParagraphUnit(child, chain, out.length);
      // A serializer may materialize a placeholder paragraph for an otherwise
      // empty body. With no text, direct paragraph properties, or table
      // context, it carries no formatting dimension to compare; section
      // properties are measured independently below.
      // Likewise the placeholder paragraph a reader keeps in a block container
      // whose content Accept/Reject removed, whatever paragraph properties it
      // keeps: the emptied container is reported as a `contentControl`
      // unrepresented change (#1386, #1102).
      const placeholder = unit.text.length === 0 && isEmptiedContainerPlaceholder(child, emptiedMarker);
      if (
        !placeholder &&
        (includeEmpty || unit.text.length > 0 || unit.pPrProps.size > 0 || unit.tableChain.length > 0)
      ) {
        out.push(unit);
        locations?.push(child);
      }
      continue;
    }
    if (child.tagName === 'w:tbl') {
      const tblPr = findChildByTagName(child, 'w:tblPr');
      for (const row of childElements(child)) {
        if (row.tagName !== 'w:tr') continue;
        const trPr = findChildByTagName(row, 'w:trPr');
        for (const cell of childElements(row)) {
          if (cell.tagName !== 'w:tc') continue;
          const tcPr = findChildByTagName(cell, 'w:tcPr');
          collectParagraphUnits(cell, [...chain, { tblPr, trPr, tcPr }], out, skip, locations, includeEmpty, emptiedMarker);
        }
      }
      continue;
    }
    // Recurse through sdt/customXml/revision wrappers that can hold blocks.
    collectParagraphUnits(child, chain, out, skip, locations, includeEmpty, emptiedMarker);
  }
}

function collectSectionProperties(root: Element): Element[] {
  const out: Element[] = [];
  const walk = (el: Element): void => {
    for (const child of childElements(el)) {
      if (child.tagName === 'w:sectPr') {
        out.push(child);
        continue;
      }
      walk(child);
    }
  };
  walk(root);
  return out;
}

// =============================================================================
// Content alignment
// =============================================================================

/**
 * LCS over paragraph texts. O(n·m) — fine for a measurement/gate tool, not
 * intended for hot paths.
 */
function alignParagraphsByText(
  expected: ParagraphUnit[],
  actual: ParagraphUnit[],
): Array<[ParagraphUnit, ParagraphUnit]> {
  if (
    expected.length === actual.length &&
    expected.every((unit, i) => unit.text === actual[i]!.text)
  ) {
    return expected.map((unit, i) => [unit, actual[i]!]);
  }

  const n = expected.length;
  const m = actual.length;
  const table: number[] = new Array((n + 1) * (m + 1)).fill(0);
  const at = (i: number, j: number): number => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[at(i, j)] =
        expected[i]!.text === actual[j]!.text
          ? table[at(i + 1, j + 1)]! + 1
          : Math.max(table[at(i + 1, j)]!, table[at(i, j + 1)]!);
    }
  }

  const pairs: Array<[ParagraphUnit, ParagraphUnit]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (expected[i]!.text === actual[j]!.text) {
      pairs.push([expected[i]!, actual[j]!]);
      i++;
      j++;
    } else if (table[at(i + 1, j)]! >= table[at(i, j + 1)]!) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

// =============================================================================
// Comparison
// =============================================================================

const TEXT_SAMPLE_LIMIT = 80;

function sampleText(text: string): string {
  return text.length > TEXT_SAMPLE_LIMIT ? `${text.slice(0, TEXT_SAMPLE_LIMIT)}…` : text;
}

function makeTally(compared: number, divergent: number): FormattingDimensionTally {
  return {
    compared,
    divergent,
    score: compared === 0 ? 1 : (compared - divergent) / compared,
  };
}

function compareRunFormatting(
  pairs: Array<[ParagraphUnit, ParagraphUnit]>,
  divergences: FormattingDivergence[],
): FormattingDimensionTally {
  let compared = 0;
  let divergent = 0;
  for (const [expected, actual] of pairs) {
    compared += expected.text.length;
    let rangeStart = -1;
    const flushRange = (end: number): void => {
      if (rangeStart < 0) return;
      const diffs = diffPropertyMaps(
        expected.charRPrElements[rangeStart] ?? NO_RUN_FORMATTING.props,
        actual.charRPrElements[rangeStart] ?? NO_RUN_FORMATTING.props,
        RUN_PROPERTY_FRIENDLY_NAMES,
      );
      const textSample = sampleText(expected.text.slice(rangeStart, end));
      for (const diff of diffs) {
        divergences.push({
          scope: 'run',
          paragraphIndex: expected.index,
          textSample,
          ...diff,
        });
      }
      rangeStart = -1;
    };
    for (let i = 0; i < expected.text.length; i++) {
      if (expected.charRPrKeys[i] === actual.charRPrKeys[i]) {
        flushRange(i);
        continue;
      }
      divergent++;
      // Coalesce contiguous chars with the same key pair into one report range.
      if (
        rangeStart >= 0 &&
        (expected.charRPrKeys[i] !== expected.charRPrKeys[rangeStart] ||
          actual.charRPrKeys[i] !== actual.charRPrKeys[rangeStart])
      ) {
        flushRange(i);
      }
      if (rangeStart < 0) rangeStart = i;
    }
    flushRange(expected.text.length);
  }
  return makeTally(compared, divergent);
}

function compareParagraphFormatting(
  pairs: Array<[ParagraphUnit, ParagraphUnit]>,
  divergences: FormattingDivergence[],
  excuseFinalMarkMerges = false,
): FormattingDimensionTally {
  let divergent = 0;
  // A paragraph merged into its story's last paragraph mark takes that mark's
  // run properties, which Word gives no way to track (#1664): only its
  // paragraph-mark w:rPr is excused; w:pPr and run formatting still count.
  const withoutMarkRunProperties = (properties: Map<string, string>): Map<string, string> => {
    const kept = new Map(properties);
    kept.delete('w:rPr');
    return kept;
  };
  for (const [expected, actual] of pairs) {
    const excused = excuseFinalMarkMerges && actual.finalMarkMerge;
    const expectedProperties = excused ? withoutMarkRunProperties(expected.pPrProps) : expected.pPrProps;
    const actualProperties = excused ? withoutMarkRunProperties(actual.pPrProps) : actual.pPrProps;
    if (containerKey(expectedProperties) === containerKey(actualProperties)) continue;
    divergent++;
    for (const diff of diffPropertyMaps(
      expectedProperties,
      actualProperties,
      PARAGRAPH_PROPERTY_FRIENDLY_NAMES,
    )) {
      divergences.push({
        scope: 'paragraph',
        paragraphIndex: expected.index,
        textSample: sampleText(expected.text),
        ...diff,
      });
    }
  }
  return makeTally(pairs.length, divergent);
}

function compareTableFormatting(
  pairs: Array<[ParagraphUnit, ParagraphUnit]>,
  divergences: FormattingDivergence[],
): FormattingDimensionTally {
  let compared = 0;
  let divergent = 0;
  for (const [expected, actual] of pairs) {
    if (expected.tableChain.length === 0 && actual.tableChain.length === 0) continue;
    compared++;
    if (expected.tableKey === actual.tableKey) continue;
    divergent++;
    if (expected.tableChain.length !== actual.tableChain.length) {
      divergences.push({
        scope: 'table',
        property: 'tableNesting',
        kind: 'changed',
        expectedValue: String(expected.tableChain.length),
        actualValue: String(actual.tableChain.length),
        paragraphIndex: expected.index,
        textSample: sampleText(expected.text),
      });
      continue;
    }
    for (let level = 0; level < expected.tableChain.length; level++) {
      const expectedLevel = expected.tableChain[level]!;
      const actualLevel = actual.tableChain[level]!;
      const containers: Array<[Element | null, Element | null]> = [
        [expectedLevel.tblPr, actualLevel.tblPr],
        [expectedLevel.trPr, actualLevel.trPr],
        [expectedLevel.tcPr, actualLevel.tcPr],
      ];
      for (const [expectedContainer, actualContainer] of containers) {
        for (const diff of diffPropertyMaps(
          propertyMap(expectedContainer, REVISION_PROPERTY_TAGS),
          propertyMap(actualContainer, REVISION_PROPERTY_TAGS),
          {},
        )) {
          divergences.push({
            scope: 'table',
            paragraphIndex: expected.index,
            textSample: sampleText(expected.text),
            ...diff,
          });
        }
      }
    }
  }
  return makeTally(compared, divergent);
}

const STORY_KIND_BY_REFERENCE_TAG: Readonly<Record<string, StoryKind>> = {
  'w:headerReference': 'header',
  'w:footerReference': 'footer',
};

const STORY_ROLE_SET: ReadonlySet<string> = new Set(STORY_ROLES);

/**
 * The header/footer reference each section shows per kind and type, with
 * inheritance resolved, keyed by the canonical reference element. Kinds with
 * a reference Word cannot place (a missing or unknown `w:type`, or two
 * references of one type in one section) are listed in `unresolved`, and
 * their divergences are never treated as redundant.
 */
interface SectionStoryReferences {
  shown: ReadonlyMap<string, string | undefined>;
  unresolved: ReadonlySet<StoryKind>;
}

function sectionStoryReferences(sections: readonly Element[]): SectionStoryReferences {
  const explicit = new Map<string, string>();
  const unresolved = new Set<StoryKind>();
  sections.forEach((sectPr, sectionOrdinal) => {
    for (const reference of childElements(sectPr)) {
      const kind = STORY_KIND_BY_REFERENCE_TAG[reference.tagName];
      if (!kind) continue;
      const role = reference.getAttribute('w:type') ?? '';
      const key = `${sectionOrdinal}:${kind}:${role}`;
      if (!STORY_ROLE_SET.has(role) || explicit.has(key)) {
        unresolved.add(kind);
        continue;
      }
      explicit.set(key, canonicalizeElement(reference));
    }
  });
  const shown = new Map<string, string | undefined>();
  for (const slot of inheritStoryReferences(sections.length, ({ sectionOrdinal, kind, role }) =>
    explicit.get(`${sectionOrdinal}:${kind}:${role}`))) {
    shown.set(`${slot.sectionOrdinal}:${slot.kind}:${slot.role}`, slot.value);
  }
  return { shown, unresolved };
}

/**
 * Whether two sections at the same index show the same header (footer)
 * story of every type once inheritance is resolved. Within one relationship
 * id space, an explicit reference to the part the section would inherit
 * anyway shows the same pages as no reference, so a literal difference
 * between the two is not a formatting divergence. Word writes that shape
 * when it deletes a section break before a section with no references of its
 * own: the removed section's references move onto the following one. Every
 * type is compared, displayed or not, because a later section that turns
 * `w:titlePg` on inherits through a slot this section does not display.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @see https://github.com/UseJunior/safe-docx/issues/1203
 */
function showsSameStories(
  expected: SectionStoryReferences,
  actual: SectionStoryReferences,
  sectionOrdinal: number,
  kind: StoryKind,
): boolean {
  if (expected.unresolved.has(kind) || actual.unresolved.has(kind)) return false;
  return STORY_ROLES.every((role: StoryRole) => {
    const key = `${sectionOrdinal}:${kind}:${role}`;
    return expected.shown.get(key) === actual.shown.get(key);
  });
}

function compareSectionFormatting(
  expectedRoot: Element,
  actualRoot: Element,
  divergences: FormattingDivergence[],
): FormattingDimensionTally {
  const expectedSections = collectSectionProperties(expectedRoot);
  const actualSections = collectSectionProperties(actualRoot);
  const expectedStories = sectionStoryReferences(expectedSections);
  const actualStories = sectionStoryReferences(actualSections);
  const compared = Math.max(expectedSections.length, actualSections.length);
  let divergent = 0;
  for (let i = 0; i < compared; i++) {
    const expectedProps = propertyMap(expectedSections[i] ?? null, REVISION_PROPERTY_TAGS);
    const actualProps = propertyMap(actualSections[i] ?? null, REVISION_PROPERTY_TAGS);
    if (containerKey(expectedProps) === containerKey(actualProps)) continue;
    const bothPresent = i < expectedSections.length && i < actualSections.length;
    const diffs = diffPropertyMaps(expectedProps, actualProps, {}).filter((diff) => {
      const kind = STORY_KIND_BY_REFERENCE_TAG[diff.property];
      return !(bothPresent && kind && showsSameStories(expectedStories, actualStories, i, kind));
    });
    if (diffs.length === 0) continue;
    divergent++;
    for (const diff of diffs) {
      divergences.push({
        scope: 'section',
        paragraphIndex: -1,
        textSample: '',
        sectionIndex: i,
        ...diff,
      });
    }
  }
  return makeTally(compared, divergent);
}

/**
 * The actual view's final body paragraph when it is terminal paragraph-mark
 * residue: an empty last block that is the one paragraph the actual view
 * has beyond the expected view's paragraph topology.
 */
function terminalResidueParagraph(
  expectedDocumentXml: string,
  actualDocumentXml: string,
  actualRoot: Element,
  emptiedMarker: string | undefined,
): Element | undefined {
  const body = childElements(actualRoot).find((child) => child.tagName === 'w:body') ??
    (actualRoot.tagName === 'w:body' ? actualRoot : undefined);
  if (!body) return undefined;
  const blocks = childElements(body).filter((child) => child.tagName !== 'w:sectPr');
  const last = blocks[blocks.length - 1];
  if (!last || last.tagName !== 'w:p') return undefined;
  const pPr = findChildByTagName(last, 'w:pPr');
  if (pPr && findChildByTagName(pPr, 'w:sectPr')) return undefined;
  const isEmpty = (text: string): boolean => text.replace(/ +/gu, '') === '';
  const expected = extractRoundTripParagraphTopology(expectedDocumentXml);
  const actual = extractRoundTripParagraphTopology(actualDocumentXml, emptiedMarker);
  if (actual.length !== Math.max(expected.length, 1) + 1 || !isEmpty(actual[actual.length - 1]!)) return undefined;
  // Only the paragraph that carried the removed final mark is its residue;
  // another paragraph the projection happens to leave last still counts.
  return isMarkedTerminalResidue(last) ? last : undefined;
}

/**
 * Compare the formatting carried by two word/document.xml views.
 *
 * The views are expected to hold comparable content (e.g. two reconstruction
 * candidates for the same comparison, or the same projection of each); use
 * compareProjectedFormattingFidelity to compare tracked-changes candidates
 * whose revision-markup granularity may differ.
 */
export function compareFormattingFidelity(
  expectedDocumentXml: string,
  actualDocumentXml: string,
): FormattingFidelityReport {
  return measureFormattingFidelity(expectedDocumentXml, actualDocumentXml, {});
}

/** Bound stories retain empty paragraphs so moving spacing to another line is observable. */
export function boundStoryFormattingMatches(expectedXml: string, actualXml: string): boolean {
  return measureFormattingFidelity(expectedXml, actualXml, { includeEmpty: true, preserveBlankPositions: true }).score === 1;
}

/**
 * {@link compareFormattingFidelity}, optionally leaving out terminal
 * paragraph-mark residue: when `skipTerminalResidue` is set and the actual
 * view is a projection whose final paragraph mark resolved away (see
 * `finalParagraphMarkResolvesAway`), the one empty final paragraph that mark
 * leaves is not counted, as the paragraph topology check does not count it
 * (#1027, #1664). The paragraph must carry the residue marker
 * `projectWithSurvivingMarkProperties` stamps with `markTerminalResidue`.
 * With `excuseFinalMarkMerges`, a paragraph that projection tagged with
 * `markFinalMarkMerges` is not held to its paragraph-mark run properties.
 * `emptiedMarker` is the name `markWholeTrackedContainers` marked the actual
 * view's candidate with; the expected view is never marked (#1953).
 */
function measureFormattingFidelity(
  expectedDocumentXml: string,
  actualDocumentXml: string,
  options: { readonly skipTerminalResidue?: boolean; readonly excuseFinalMarkMerges?: boolean; readonly includeEmpty?: boolean; readonly preserveBlankPositions?: boolean; readonly emptiedMarker?: string },
): FormattingFidelityReport {
  const expectedRoot = parseDocumentXml(
    normalizeVolatilePagerefCachesForComparison(expectedDocumentXml),
  );
  const actualRoot = parseDocumentXml(
    normalizeVolatilePagerefCachesForComparison(actualDocumentXml),
  );

  const expectedUnits: ParagraphUnit[] = [];
  const actualUnits: ParagraphUnit[] = [];
  collectParagraphUnits(expectedRoot, [], expectedUnits, undefined, undefined, options.includeEmpty);
  collectParagraphUnits(
    actualRoot,
    [],
    actualUnits,
    options.skipTerminalResidue
      ? terminalResidueParagraph(expectedDocumentXml, actualDocumentXml, actualRoot, options.emptiedMarker)
      : undefined,
    undefined, options.includeEmpty, options.emptiedMarker,
  );

  // Pair blank lines by position when both projections have the same topology.
  // Otherwise retain the placeholder convention, keeping original ordinals.
  if (options.includeEmpty && !options.preserveBlankPositions && expectedUnits.length !== actualUnits.length) {
    for (const units of [expectedUnits, actualUnits]) {
      for (let index = units.length - 1; index >= 0; index--) {
        const unit = units[index]!;
        if (!unit.text && !unit.pPrProps.size && !unit.tableChain.length) units.splice(index, 1);
      }
    }
  }
  const pairs = alignParagraphsByText(expectedUnits, actualUnits);

  const divergences: FormattingDivergence[] = [];
  const runFormatting = compareRunFormatting(pairs, divergences);
  const paragraphFormatting = compareParagraphFormatting(pairs, divergences, options.excuseFinalMarkMerges);
  const tableFormatting = compareTableFormatting(pairs, divergences);
  const sectionFormatting = compareSectionFormatting(expectedRoot, actualRoot, divergences);

  const totalParagraphs = expectedUnits.length + actualUnits.length;
  const alignmentCoverage = totalParagraphs === 0 ? 1 : (2 * pairs.length) / totalParagraphs;
  const dimensions = [runFormatting, paragraphFormatting, tableFormatting, sectionFormatting].filter(
    (dimension) => dimension.compared > 0,
  );
  const dimensionScore =
    dimensions.length === 0
      ? 1
      : dimensions.reduce((sum, dimension) => sum + dimension.score, 0) / dimensions.length;

  return {
    score: alignmentCoverage * dimensionScore,
    runFormatting,
    paragraphFormatting,
    tableFormatting,
    sectionFormatting,
    unalignedExpectedParagraphs: expectedUnits.length - pairs.length,
    unalignedActualParagraphs: actualUnits.length - pairs.length,
    divergences,
  };
}

// =============================================================================
// Projection-based candidate comparison
// =============================================================================

export interface ProjectedFormattingFidelity {
  /** Fidelity of accept-all(actual) measured against accept-all(expected). */
  accept: FormattingFidelityReport;
  /** Fidelity of reject-all(actual) measured against reject-all(expected). */
  reject: FormattingFidelityReport;
  /** min(accept.score, reject.score) — a candidate must preserve both projections. */
  score: number;
}

/**
 * Compare two tracked-changes candidates projection-to-projection, the same
 * stance the round-trip text oracle adopted in #347: accept-all and
 * reject-all projections strip revision markup, so candidates that encode
 * the same result with different w:ins/w:del granularity score 1.0 unless
 * their formatting actually diverges.
 */
export function compareProjectedFormattingFidelity(
  expectedCandidateXml: string,
  actualCandidateXml: string,
): ProjectedFormattingFidelity {
  const accept = compareFormattingFidelity(
    acceptAllChanges(expectedCandidateXml),
    acceptAllChanges(actualCandidateXml),
  );
  const reject = compareFormattingFidelity(
    rejectAllChanges(expectedCandidateXml),
    rejectAllChanges(actualCandidateXml),
  );
  return { accept, reject, score: Math.min(accept.score, reject.score) };
}

/**
 * Measure one tracked candidate against the authoritative source sides.
 *
 * Each projection is read with the surviving mark's properties
 * (`projectWithSurvivingMarkProperties`), the same reading the paragraph
 * property check uses (#1493), and a final empty paragraph left by a final
 * paragraph mark the projection removes is not counted against the candidate,
 * as the paragraph topology check does not count it (#1027). Before #1664 the
 * Reject side was read with the acceptor's LibreOffice merge rule, which
 * refused redlines whose only difference was on an empty paragraph that a
 * rejected inserted paragraph runs into.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1664
 */
export function compareSourceProjectedFormattingFidelity(
  originalXml: string,
  revisedXml: string,
  candidateXml: string,
): ProjectedFormattingFidelity {
  const measure = (expectedXml: string, revision: 'w:ins' | 'w:del', projection: 'accept' | 'reject') => {
    const residue = finalParagraphMarkResolvesAway(candidateXml, projection);
    const { xml: stamped, marker } = markWholeTrackedContainers(candidateXml, revision);
    return measureFormattingFidelity(
      expectedXml,
      projectWithSurvivingMarkProperties(stamped, projection, {
        markTerminalResidue: residue,
        markFinalMarkMerges: true,
      }),
      { skipTerminalResidue: residue, excuseFinalMarkMerges: true, includeEmpty: projection === 'reject', emptiedMarker: marker },
    );
  };
  const accept = measure(revisedXml, 'w:del', 'accept');
  const reject = measure(originalXml, 'w:ins', 'reject');
  return { accept, reject, score: Math.min(accept.score, reject.score) };
}

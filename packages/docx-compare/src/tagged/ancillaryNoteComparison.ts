import { XMLSerializer } from '@xmldom/xmldom';
import {
  type FormatDetectionSettings,
  parseXml,
  type WmlElement,
} from '@usejunior/docx-core';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { buildTaggedTreePublication } from './taggedTreeShadow.js';
import { refuseUnreportedBlockContainer } from './unrepresentedChanges.js';
import type { RevisionGroupingPolicy, UnrepresentedChange } from '../compare-types.js';
import { readingSignature } from './runContent.js';
import { scopeIndependentNoteCopy } from './compatibilityAttributes.js';
import { serializeWithoutWordSaveMarkers } from './wordSaveMarkers.js';
import {
  backfillParentReferences,
  findBody,
  parseDocumentXml,
} from './xmlToWmlElement.js';
import { ComparisonError } from '../errors.js';
import { appendAll } from '@usejunior/docx-core';

const serializer = new XMLSerializer();
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

export interface NoteDefinitionComparisonOptions {
  author: string;
  /** The revision date; `null` writes revisions without `w:date`. */
  date: Date | null;
  formatDetection?: FormatDetectionSettings;
  /**
   * Receives the definition's content-control property changes (a changed
   * `w:sdtPr`, `w:sdtEndPr` or `w:customXmlPr`), which no revision markup can
   * carry, so the caller can list them instead of dropping them.
   */
  unrepresentedChanges?: UnrepresentedChange[];
  /**
   * The main story's grouping, so a note redline reads like the body's
   * (#1526). Omitted, the serializer's public default applies.
   */
  revisionGrouping?: RevisionGroupingPolicy;
}

/** The namespace declarations in scope at `entry`, nearest first. */
function namespaceDeclarations(entry: Element): Map<string, string> {
  const declarations = new Map<string, string>();
  let current: Element | null = entry;
  while (current) {
    for (let i = 0; i < current.attributes.length; i++) {
      const attr = current.attributes.item(i)!;
      if (attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) {
        if (!declarations.has(attr.name)) declarations.set(attr.name, attr.value);
      }
    }
    current = current.parentNode?.nodeType === 1 ? current.parentNode as Element : null;
  }
  return declarations;
}

function namespaceAttributes(entry: Element): string {
  const declarations = namespaceDeclarations(entry);
  if (!declarations.has('xmlns:w')) declarations.set('xmlns:w', W_NS);
  return [...declarations]
    .map(([name, value]) => ` ${name}="${value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"`)
    .join('');
}

function wrapDefinition(entry: Element): string {
  let content = '';
  for (let child = entry.firstChild; child; child = child.nextSibling) {
    content += serializer.serializeToString(child);
  }
  return `<w:document${namespaceAttributes(entry)}><w:body>${content}</w:body></w:document>`;
}

function prepareDefinition(entry: Element): string {
  const root = parseDocumentXml(wrapDefinition(entry));
  backfillParentReferences(root);
  const body = findBody(root);
  if (!body) throw new NoteDefinitionComparisonDeclinedError('its story could not be built');
  return serializer.serializeToString(root);
}

/** The blocks of a definition's story. */
function definitionBlocks(xml: string): Element[] {
  const body = parseXml(xml).getElementsByTagName('w:body').item(0);
  if (!body) throw new NoteDefinitionComparisonDeclinedError('it emitted no story body');
  return Array.from(body.childNodes).filter((node): node is Element => node.nodeType === 1);
}

/**
 * What a definition reads as, apart from its own `w:id`
 * (`readingSignature`): its text, white space shown or not, structure,
 * formatting and every attribute that is not save data, so hyperlinks, fields,
 * comment anchors and content-control properties count too. What its scope
 * decides is read too (`scopeIndependentNoteCopy`): its markup-compatibility
 * lists count by the namespaces they name. Null when the reading would miss
 * what its scope decides: a list names a prefix bound to nothing, or
 * `xml:space` is set above a text element (see `sameDefinitionStory`).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1980
 */
function definitionReading(entry: Element): string | null {
  const copy = scopeIndependentNoteCopy(entry);
  if (!copy) return null;
  copy.removeAttributeNS(W_NS, 'id');
  return readingSignature(copy as WmlElement);
}

/**
 * Whether two definitions need no comparison. They do not when they read the
 * same (`definitionReading`). When either has no reading, because its scope
 * decides something a reading cannot see, they need none only when their
 * prepared stories are written alike, less Word's save markers. The prepared
 * stories hold the definitions' content under the namespaces in scope, and
 * not their own `w:id`, so a renumbered note that is unchanged as written
 * still takes this path.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1980
 */
function sameDefinitionStory(
  originalEntry: Element,
  revisedEntry: Element,
  originalXml: string,
  revisedXml: string,
): boolean {
  const originalReading = definitionReading(originalEntry);
  const revisedReading = definitionReading(revisedEntry);
  if (originalReading !== null && revisedReading !== null) return originalReading === revisedReading;
  return serializeWithoutWordSaveMarkers(parseXml(originalXml).documentElement) ===
    serializeWithoutWordSaveMarkers(parseXml(revisedXml).documentElement);
}

/**
 * A copy of a note definition that still reads as it did in its notes part:
 * it declares every namespace in scope there. A prefix in a
 * markup-compatibility list, such as an `mc:Choice`'s `Requires`, is read by
 * the namespace it is bound to, and Word binds them on the notes part root.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1980
 */
export function copyDefinition(entry: Element): Element {
  const copy = entry.cloneNode(true) as Element;
  for (const [name, value] of namespaceDeclarations(entry)) copy.setAttributeNS(XMLNS_NS, name, value);
  return copy;
}

/**
 * Compare one corresponding footnote or endnote definition as an independent
 * Word story.
 * Tagged construction and publication are reused so paragraphs, runs, fields,
 * and formatting receive the same structural treatment as the main story
 * while matches cannot leak across definition boundaries.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @see https://github.com/UseJunior/safe-docx/issues/763
 * @see https://github.com/UseJunior/safe-docx/issues/996
 */
/**
 * The in-place comparison of one note definition declined: it could not
 * build the definition's story, its own Accept/Reject text check failed, or
 * it emitted no story body. The caller keeps the separate-definition redline,
 * which still tracks every change.
 */
export class NoteDefinitionComparisonDeclinedError extends ComparisonError {
  constructor(reason: string) {
    super(`Note definition comparison declined: ${reason}`, {
      code: 'NOTE_DEFINITION_COMPARISON_DECLINED',
      family: 'ComparisonProofFailure',
    });
    this.name = 'NoteDefinitionComparisonDeclinedError';
  }
}

export function compareNoteDefinitions(
  originalEntry: Element,
  revisedEntry: Element,
  options: NoteDefinitionComparisonOptions,
): Element[] {
  const originalXml = prepareDefinition(originalEntry);
  const revisedXml = prepareDefinition(revisedEntry);
  // Definitions that read the same need no comparison, and only those: one
  // whose only difference is white space coming to show still differs.
  if (sameDefinitionStory(originalEntry, revisedEntry, originalXml, revisedXml)) return definitionBlocks(revisedXml);
  const publication = buildTaggedTreePublication({
    originalXml,
    revisedXml,
    author: options.author,
    date: options.date,
    detectFormatChanges: options.formatDetection?.detectFormatChanges ?? true,
    detectMoves: false,
    revisionGrouping: options.revisionGrouping,
  });
  refuseUnreportedBlockContainer(
    publication.unrepresentedChanges,
    revisedEntry.localName === 'endnote' ? 'word/endnotes.xml' : 'word/footnotes.xml',
  );
  const comparedXml = publication.xml;
  const expectedAccepted = extractRoundTripComparisonText(
    acceptAllChanges(revisedXml),
  );
  const expectedRejected = extractRoundTripComparisonText(
    rejectAllChanges(originalXml),
  );
  const actualAccepted = extractRoundTripComparisonText(acceptAllChanges(comparedXml));
  const actualRejected = extractRoundTripComparisonText(rejectAllChanges(comparedXml));
  if (actualAccepted !== expectedAccepted || actualRejected !== expectedRejected) {
    throw new NoteDefinitionComparisonDeclinedError('its Accept/Reject text differs from the inputs');
  }
  // A content-control property change has no revision markup (CT_SdtPr
  // admits none), so the redline carries the revised properties and the
  // change is listed, as in the main story.
  options.unrepresentedChanges?.push(
    ...publication.unrepresentedChanges.filter((change) => change.scope === 'contentControl'),
  );
  return definitionBlocks(comparedXml);
}

export interface CorrespondingNotePair {
  originalId: string;
  revisedId: string;
  /** Zero-based position of the pair among the paragraph's anchors of the kind. */
  ordinal: number;
  /** The paragraph's anchor IDs of the kind after Reject, in document order. */
  originalSequence: string[];
  /** The paragraph's anchor IDs of the kind after Accept, in document order. */
  revisedSequence: string[];
}

function hasAncestor(element: Element, tagName: string): boolean {
  let current: Node | null = element.parentNode;
  while (current?.nodeType === 1) {
    if ((current as Element).tagName === tagName) return true;
    current = current.parentNode;
  }
  return false;
}

function nearestParagraph(element: Element): Element | null {
  let current: Node | null = element.parentNode;
  while (current?.nodeType === 1) {
    if ((current as Element).tagName === 'w:p') return current as Element;
    current = current.parentNode;
  }
  return null;
}

/**
 * Pair the deleted and inserted note references of one kind that final tagged
 * markup leaves in the same paragraph, by ordinal. A paragraph qualifies only
 * when its Reject and Accept anchor sequences have equal length and every
 * position is either one live reference or a deleted reference opposite an
 * inserted one; added, removed, moved or doubly wrapped anchors decline the
 * whole paragraph. Each paired identifier must occur exactly once in the
 * emitted story, so a copied or repeated reference is never treated as one
 * aligned note. Collision-renumbered and pre-distinct identifiers pair alike;
 * callers still verify both source paragraphs and the definition shapes.
 * Footnote and endnote identifiers are separate spaces, so references of the
 * other kind never take part in a pairing.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.7
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 * @see https://github.com/UseJunior/safe-docx/issues/852
 * @see https://github.com/UseJunior/safe-docx/issues/996
 */
export function findCorrespondingNotePairs(
  documentXml: string,
  kind: 'footnote' | 'endnote',
): CorrespondingNotePair[] {
  const document = parseXml(documentXml);
  const references = Array.from(document.getElementsByTagName(`w:${kind}Reference`));
  const occurrences = new Map<string, number>();
  const paragraphs = new Map<Element | null, Element[]>();
  for (const reference of references) {
    const id = reference.getAttribute('w:id') ?? '';
    occurrences.set(id, (occurrences.get(id) ?? 0) + 1);
    const paragraph = nearestParagraph(reference);
    if (!paragraphs.has(paragraph)) paragraphs.set(paragraph, []);
    paragraphs.get(paragraph)!.push(reference);
  }
  const candidates: CorrespondingNotePair[] = [];
  for (const [paragraph, anchors] of paragraphs) {
    if (!paragraph) continue;
    const states = anchors.map((reference) => {
      const deleted = hasAncestor(reference, 'w:del');
      const inserted = hasAncestor(reference, 'w:ins');
      if (hasAncestor(reference, 'w:moveFrom') || hasAncestor(reference, 'w:moveTo') || (deleted && inserted)) {
        return 'other';
      }
      return deleted ? 'del' : inserted ? 'ins' : 'live';
    });
    if (states.includes('other')) continue;
    const rejected = anchors.filter((_, index) => states[index] !== 'ins');
    const accepted = anchors.filter((_, index) => states[index] !== 'del');
    if (rejected.length !== accepted.length) continue;
    const originalSequence = rejected.map((reference) => reference.getAttribute('w:id') ?? '');
    const revisedSequence = accepted.map((reference) => reference.getAttribute('w:id') ?? '');
    const pairs: CorrespondingNotePair[] = [];
    let aligned = true;
    for (let ordinal = 0; ordinal < rejected.length; ordinal++) {
      const deleted = rejected[ordinal]!;
      const inserted = accepted[ordinal]!;
      if (deleted === inserted) continue;
      const originalId = originalSequence[ordinal]!;
      const revisedId = revisedSequence[ordinal]!;
      if (
        states[anchors.indexOf(deleted)] !== 'del' ||
        states[anchors.indexOf(inserted)] !== 'ins' ||
        originalId === revisedId ||
        occurrences.get(originalId) !== 1 ||
        occurrences.get(revisedId) !== 1
      ) {
        aligned = false;
        break;
      }
      pairs.push({ originalId, revisedId, ordinal, originalSequence, revisedSequence });
    }
    if (aligned) appendAll(candidates, pairs);
  }
  return candidates;
}

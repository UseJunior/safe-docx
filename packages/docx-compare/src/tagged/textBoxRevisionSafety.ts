import { createHash, RUN_PROPERTY_FRIENDLY_NAMES } from '@usejunior/docx-core';
import {
  buildRPrChangeElement,
  createPropertyChangeRecord,
  createRevisionContainer,
  REVISION_WRAPPER_ELEMENT_NAME_SET,
  TRACKED_CHANGE_ELEMENT_NAMES,
} from '@usejunior/docx-core/revisions';
import { PARAGRAPH_PROPERTY_FRIENDLY_NAMES } from '../propertyNaming.js';
import { boundStoryFormattingMatches } from './formattingFidelity.js';
import { readSettingsXml } from './settingsPart.js';
import { posix } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import {
  auditSectPr,
  DocxArchive,
  OOXML,
  parseXml,
  type SectPrBinding,
} from '@usejunior/docx-core';
import { canonicalNode } from './opaquePassthrough.js';
import { canonicalizeRuns } from './runContent.js';
import { isWordSaveMarker, removeWordSaveIds, removeWordSaveMarkers } from './wordSaveMarkers.js';
import { createResolvedStoryReader, owningRelationshipsPath } from './storyRelationshipIdentity.js';
import {
  MC_NAMESPACE,
  groupElementsByTagNameNS,
  type MarkupCompatibilityGroup,
} from '../markupCompatibility.js';
import {
  acceptAllChanges,
  compareTexts,
  rejectAllChanges,
} from './trackChangesAcceptorAst.js';
import { projectWithSurvivingMarkProperties } from './paragraphPropertyParity.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { parseDocumentXml } from './xmlToWmlElement.js';
import {
  copyIdentityTokens,
  pairTextBoxCandidates,
  textBoxPairingCandidates,
} from './textBoxIdentityPairing.js';
import {
  pageStorySlots,
  effectiveStorySlot,
  isBlankStoryPart,
  resolveEffectiveStoryBindings,
  storySlotKey,
  STORY_KINDS,
  STORY_ROLES,
  type EffectiveStoryBindings,
} from './effectiveStoryBindings.js';
import {
  BLANK_STORY_IDENTITY,
  pairStoriesThroughSectionAlignment,
} from './sectionAlignedStoryPairing.js';
import {
  addParagraphMarkRevisionMarker,
  createRevisionMarkingPass,
  holdsAnnotationIds,
  type RevisionMarkingPass,
  wrapRunWithTrackChange,
} from './revisionMarkup.js';
import { importRelationshipTarget } from './relationshipIdCollision.js';
import { rowShape } from './tableTopologyGuard.js';
import { PayloadFingerprints, resolvePartPath, sectionIndexOf } from './picturePayload.js';
import type { UnrepresentedChange, UnrepresentedDrawingChange } from '../compare-types.js';
import { ComparisonError } from '../errors.js';
import { compareCodeUnits } from '@usejunior/docx-core';
import { appendAll, maxOf } from '@usejunior/docx-core';
import { leadsToPackagePart } from './relationshipTarget.js';

const VML_NS = 'urn:schemas-microsoft-com:vml';
const RELATIONSHIPS_NS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELATIONSHIPS_NS =
  'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_VML_NS = 'urn:schemas-microsoft-com:office:office';
const WORDPROCESSING_DRAWING_NS =
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const serializer = new XMLSerializer();

export interface TextBoxRevisionChange {
  index: number;
  partPath?: string;
  reason?: string;
  originalParagraphId?: string;
  revisedParagraphId?: string;
  /**
   * The container the change is in when it is not a `w:txbxContent`, such as
   * a header/footer story page the package projection check compared. When
   * set it replaces the `w:txbxContent[index]` locator, so the error does not
   * point at a text box a document without one does not have (#1420).
   */
  container?: string;
}

export class UnsupportedTextBoxRevisionError extends ComparisonError {
  readonly changes: TextBoxRevisionChange[];

  constructor(changes: TextBoxRevisionChange[]) {
    const locations = changes
      .map(({ index, partPath, reason, originalParagraphId, revisedParagraphId, container }) => {
        const paragraphIds = [...new Set(
          [originalParagraphId, revisedParagraphId].filter(
            (value): value is string => value !== undefined,
          ),
        )];
        const locator = container ?? `${partPath ?? 'word/document.xml'}#w:txbxContent[${index}]`;
        const paragraphSuffix = paragraphIds.length > 0
          ? ` (paragraph ${paragraphIds.join(' → ')})`
          : '';
        return `${locator}${paragraphSuffix}${reason ? `: ${reason}` : ''}`;
      })
      .join(', ');
    const subject = changes.length > 0 && changes.every((change) => change.container !== undefined)
      ? 'header/footer story'
      : 'w:txbxContent';
    super(
      `The requested ${subject} change is outside the comparison engine's ` +
        `supported Word-readable story subset. Changed container(s): ${locations}`,
      { code: 'UNSUPPORTED_TEXT_BOX_REVISION', family: 'UnsupportedContent' },
    );
    this.name = 'UnsupportedTextBoxRevisionError';
    this.changes = changes;
  }
}

export interface TextBoxStoryInput {
  /**
   * Position in the raw `w:txbxContent` sequence. This is a storage address —
   * it addresses one stored copy of a text box and is the key the splice step
   * resolves against. It is not the number to show anybody.
   */
  index: number;
  /**
   * Position in the sequence of text boxes a reader can see, counting one
   * `mc:AlternateContent` as one box. This is the ordinal that goes in a
   * user-facing `#w:txbxContent[N]` locator.
   */
  visualIndex: number;
  /** A paired original box can have moved relative to the revised one. */
  originalVisualIndex?: number;
  originalPartPath?: string;
  partPath: string;
  container: 'textBox' | 'ancillaryPart';
  /**
   * `inserted` and `deleted` are lifecycle stories: the part exists on one
   * side only because the section slot selecting it was added or removed.
   */
  ancillaryMode?: 'ordinary' | 'inserted' | 'deleted';
  /**
   * Original-side section slots a `deleted` story was selected by. The outer
   * comparison decides where the removed part lands in the output, so these
   * slots, not `partPath`, identify the story there
   * (see `deletedAncillaryStoryOutputPaths`).
   */
  selectedSlots?: ReadonlyArray<Pick<SectPrBinding, 'sectionOrdinal' | 'kind' | 'role'>>;
  /**
   * Set on an `inserted` or `deleted` story whose slot both documents select
   * because `normalizeExplicitStorySlots` gave the side without a reference a
   * blank story there (#1394). Its part stays selected in both projections,
   * so it is written to `partPath` without the reference checks a section
   * lifecycle needs.
   */
  slotLifecycle?: boolean;
  /**
   * Set on an `inserted` story that replaces, on the same pages, an original
   * story whose scaffold differs from it (`sectionAlignedOrdinaryStoryInputs`,
   * #1475): the original story, projected to Reject All. It is copied into
   * the part ahead of the inserted content and tracked as deleted, so Reject
   * All shows it and Accept All the revised story.
   */
  replacedStoryXml?: string;
  /**
   * The placeholder token a header/footer box compared inside its whole part
   * is found by in the compared part (#1384). Absent for every other story.
   */
  placeholder?: string;
  original: Buffer;
  revised: Buffer;
}

export interface TextBoxStoryComparisonPlan {
  outerOriginal: Buffer;
  outerRevised: Buffer;
  /**
   * The original main document as the redline's Reject All shows it: a body
   * box stored differently in the two documents (VML only, DrawingML only,
   * or twinned in `mc:AlternateContent`) carries the revised storage around
   * the original story (#1383).
   */
  originalDocumentXml: string;
  revisedDocumentXml: string;
  stories: TextBoxStoryInput[];
  validateAncillaryProjection: boolean;
  hasAncillaryTextBoxStories: boolean;
  /**
   * True when a body text box has no counterpart in the other document. The
   * outer comparison tracks its anchor run, and the caller marks its story
   * with `markTrackedTextBoxLifecycles` (#1031).
   */
  hasUnpairedTextBoxes: boolean;
  /**
   * Header and footer parts compared whole because a text box was inserted
   * into or deleted from them; the caller marks those boxes' stories with
   * `markTrackedTextBoxLifecycles` (#1384).
   */
  lifecycleAncillaryPartPaths?: string[];
  /**
   * Header/footer stories were paired through the aligned sections alone
   * (#1502): every page must then show the original after Reject All and the
   * revised document after Accept All, with no listed slot excused, or the
   * comparison is refused.
   */
  exactAncillaryProjectionRequired?: boolean;
  representedAncillaryChanges: Array<{
    scope: 'header' | 'footer';
    kind: 'added' | 'changed' | 'removed';
    sectionIndex: number;
    role: 'default' | 'first' | 'even';
    partPath: string;
  }>;
  /**
   * Text boxes whose drawing (size, position, wrap) changed with no revision
   * markup to carry it: listed in `unrepresentedChanges` with the `drawing`
   * scope (#1382).
   */
  drawingChanges?: UnrepresentedChange[];
  /**
   * Header and footer parts whose whole difference is their text-box stories
   * plus the drawings in `drawingChanges`; their header/footer entry is
   * represented by those (#1382). A part with no changed story is the revised
   * part untouched, so its Reject All is the original with exactly those
   * drawings replaced by construction; a part with a changed story is held to
   * that by the projection check.
   */
  drawingAccountedPartPaths?: string[];
  /**
   * The original package with each listed header/footer drawing replaced by
   * the revised drawing around the original stories: what Reject All of the
   * redline must show, for the header/footer projection check (#1382).
   */
  ancillaryProjectionOriginal?: Buffer;
  /**
   * The original package with the listed drawings replaced that way, in the
   * parts whose listed drawings describe only their own boxes (a group, a
   * second shape or a shared template keeps the part's entry): what the
   * finished package's header/footer entries are judged against, so an entry
   * a changed section count leaves at another section index is dropped when
   * the part's stories are carried (#1487).
   */
  drawingAccountedOriginal?: Buffer;
}

function textBoxParagraphId(textBox: Element): string | undefined {
  const paragraph = textBox.getElementsByTagNameNS(OOXML.W_NS, 'p').item(0) as Element | null;
  return paragraph?.getAttributeNS(OOXML.W14_NS, 'paraId') || undefined;
}

/**
 * One entry per *visual* text box.
 *
 * Word stores a modern text box twice inside one `mc:AlternateContent` — the
 * `mc:Choice` DrawingML spelling and the `mc:Fallback` VML spelling — and
 * renders exactly one of them. An unfiltered `w:txbxContent` scan therefore
 * counts one box as two. Each group carries the rendered copy plus the stored
 * copies nobody sees, so a caller can still inspect every copy while counting
 * and numbering the way a reader does.
 *
 * @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
 * @see https://github.com/UseJunior/safe-docx/issues/794
 */
function textBoxGroups(root: Node): MarkupCompatibilityGroup[] {
  return groupElementsByTagNameNS(root, OOXML.W_NS, 'txbxContent');
}

function textBoxes(documentXml: string): MarkupCompatibilityGroup[] {
  return textBoxGroups(parseDocumentXml(documentXml));
}

/** Every stored copy of one visual text box, rendered copy first. */
function allCopies(group: MarkupCompatibilityGroup): Element[] {
  return [group.selected, ...group.unselected];
}

/**
 * Map each raw `w:txbxContent` position to the position of the visual text box
 * that owns it.
 *
 * Comparison, neutralization, and splice-back all address stored copies, so
 * they keep using raw positions; only the ordinal in a diagnostic is
 * translated. Without this, `#w:txbxContent[2]` on a document with twinned
 * boxes names the second stored copy of the *first* box, and a reader sent to
 * find it has nowhere to look.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/794
 */
function visualTextBoxOrdinals(root: Node): number[] {
  const visualByCopy = new Map<Element, number>();
  for (const [visualIndex, group] of textBoxGroups(root).entries()) {
    for (const copy of allCopies(group)) visualByCopy.set(copy, visualIndex);
  }
  return Array.from(
    (root as Element | Document).getElementsByTagNameNS(
      OOXML.W_NS,
      'txbxContent',
    ),
  ).map((copy, rawIndex) => visualByCopy.get(copy as Element) ?? rawIndex);
}

/** Count only boxes retained by Reject All, preserving raw indices as lookup keys. */
function originalBoxLocations(root: Document): number[] {
  if (!root.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent').length) return [];
  // A row revision lives in trPr instead of wrapping the box. Project a
  // private copy so the ordinary revision rules decide which boxes survive.
  const copy = root.documentElement.cloneNode(true) as Element;
  const boxes = Array.from(copy.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'));
  boxes.forEach((box, index) => box.setAttribute('data-original-box', String(index)));
  const projected = parseXml(rejectAllChanges(serializer.serializeToString(copy)));
  const locations = boxes.map(() => -1);
  for (const [ordinal, group] of textBoxGroups(projected).entries()) {
    for (const box of allCopies(group)) {
      const raw = box.getAttribute('data-original-box');
      if (raw) locations[Number(raw)] = ordinal;
    }
  }
  return locations;
}

function directChildElements(element: Element): Element[] {
  return Array.from(element.childNodes)
    .filter((child): child is Element => child.nodeType === 1);
}

function replaceChildren(target: Element, source: Element): void {
  while (target.firstChild) target.removeChild(target.firstChild);
  for (const child of Array.from(source.childNodes)) {
    target.appendChild(target.ownerDocument!.importNode(child, true));
  }
}

function placeholderToken(index: number, prefix = '__safe_docx_text_box_story_'): string {
  return `${prefix}${index}__`;
}

/**
 * A placeholder prefix that occurs in none of `documents`, so a token can
 * never match text a document already holds. The splice reads a box's text
 * as its `textContent`, so the prefix is checked against the parsed text
 * (entities decoded, runs and paragraphs joined) as well as the markup.
 */
function collisionFreePlaceholderPrefix(documents: readonly Document[]): string {
  const haystacks = documents.flatMap((document) => [
    serializer.serializeToString(document),
    document.documentElement.textContent ?? '',
  ]);
  for (let attempt = 0; ; attempt += 1) {
    const prefix = `__safe_docx_text_box_story_${attempt === 0 ? '' : `${attempt}_`}`;
    if (haystacks.every((haystack) => !haystack.includes(prefix))) return prefix;
  }
}

function createPlaceholder(textBox: Element, index: number, token = placeholderToken(index)): void {
  while (textBox.firstChild) textBox.removeChild(textBox.firstChild);
  const document = textBox.ownerDocument!;
  const paragraph = document.createElementNS(OOXML.W_NS, 'w:p');
  const run = document.createElementNS(OOXML.W_NS, 'w:r');
  const text = document.createElementNS(OOXML.W_NS, 'w:t');
  text.appendChild(
    document.createTextNode(token),
  );
  run.appendChild(text);
  paragraph.appendChild(run);
  textBox.appendChild(paragraph);
}

/**
 * The VML drawing object hosting a story: the parent of the nearest
 * `v:textbox` ancestor, when that parent is itself VML.
 *
 * Derived from the schema rather than matched against a hard-coded element
 * name. `v:textbox` (`CT_Textbox`) is the only declared parent of
 * `w:txbxContent`, and it belongs to `EG_ShapeElements`, which `CT_Shape`
 * shares with `CT_Rect`, `CT_RoundRect`, `CT_Oval`, `CT_Line`, `CT_PolyLine`,
 * `CT_Curve`, `CT_Arc`, `CT_Image`, `CT_Shapetype` and `CT_Group`
 * (`spec-compliance/ecma-376/schemas/transitional/vml-main.xsd`). Matching
 * only `v:shape` would report "no scaffold" for a schema-valid
 * `v:rect`/`v:roundrect`/`v:oval` host and — now that callers fail closed on
 * that — refuse VML the comparison handles perfectly well.
 *
 * Returns `undefined` when there is no VML `v:textbox` ancestor at all, which
 * is how a DrawingML (`wps:txbx`) box presents; `nearestDrawingMlShape` finds
 * that box's host.
 *
 * @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
 * @see https://github.com/UseJunior/safe-docx/issues/795
 */
function nearestShape(textBox: Element): Element | undefined {
  let node: Node | null = textBox.parentNode;
  while (node?.nodeType === 1) {
    const element = node as Element;
    if (element.namespaceURI === VML_NS && element.localName === 'textbox') {
      const host = element.parentNode;
      if (host?.nodeType !== 1) return undefined;
      const hostElement = host as Element;
      return hostElement.namespaceURI === VML_NS ? hostElement : undefined;
    }
    node = node.parentNode;
  }
  return undefined;
}

const WORDPROCESSING_SHAPE_NS =
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';

/**
 * The DrawingML shape hosting a story: the `wps:wsp` whose `wps:txbx` is the
 * story's parent, as a text box Word writes without a VML twin presents.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 20.4.2.38
 * @see https://github.com/UseJunior/safe-docx/issues/1383
 */
function nearestDrawingMlShape(textBox: Element): Element | undefined {
  const host = textBox.parentNode;
  if (
    host?.nodeType !== 1 ||
    (host as Element).namespaceURI !== WORDPROCESSING_SHAPE_NS ||
    (host as Element).localName !== 'txbx'
  ) {
    return undefined;
  }
  const shape = host.parentNode;
  return shape?.nodeType === 1 &&
    (shape as Element).namespaceURI === WORDPROCESSING_SHAPE_NS &&
    (shape as Element).localName === 'wsp'
    ? shape as Element
    : undefined;
}

/**
 * Fingerprint the shape that hosts a story, with the story emptied out: the
 * VML shape around a `v:textbox`, or the DrawingML `wps:wsp` around a
 * `wps:txbx`.
 *
 * Returns `undefined` when neither host is there. That is not "an empty
 * scaffold"; it is "no scaffold this function can describe", so callers MUST
 * fail closed on `undefined` on either side rather than comparing the two
 * results, exactly as they do for `relationshipClosureFingerprint`: two
 * `undefined`s are the absence of a pairing, never a successful one. A
 * standalone DrawingML box, which Word writes with no VML fallback, has its
 * `wps:wsp` host and is inside the subset (#1383).
 *
 * @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
 * @conformance ECMA-376 edition 5, Part 1 § 20.4.2.38
 * @see https://github.com/UseJunior/safe-docx/issues/795
 * @see https://github.com/UseJunior/safe-docx/issues/1383
 */
function scaffoldFingerprint(textBox: Element): string | undefined {
  const shape = nearestShape(textBox) ?? nearestDrawingMlShape(textBox);
  if (!shape) return undefined;
  const clone = shape.cloneNode(true) as Element;
  for (const nested of Array.from(
    clone.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
  )) {
    while (nested.firstChild) nested.removeChild(nested.firstChild);
  }
  return canonicalNode(clone);
}

/**
 * Is this copy one spelling of a box Word also stored another way?
 *
 * Word writes a modern text box twice inside a single `mc:AlternateContent` —
 * the `mc:Choice` DrawingML spelling and the `mc:Fallback` VML spelling — and
 * renders one of them. The DrawingML copy of such a pair has no VML host, so
 * fingerprinting it alone reports "no scaffold" for a box whose scaffold is
 * sitting in its twin.
 *
 * Failing closed on that would refuse the ordinary Word text box, so the
 * scaffold guard skips a copy inside `mc:AlternateContent`. Deciding which
 * copy of a twin is the rendered one — and therefore which scaffold governs —
 * is the `mc:AlternateContent`-aware story walk's job (#794). A standalone
 * DrawingML box is fingerprinted by its `wps:wsp` host (#1383).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/794
 * @see https://github.com/UseJunior/safe-docx/issues/795
 */
function hasAlternateContentAncestor(textBox: Element): boolean {
  let node: Node | null = textBox.parentNode;
  while (node?.nodeType === 1) {
    const element = node as Element;
    if (
      element.namespaceURI === MC_NAMESPACE &&
      element.localName === 'AlternateContent'
    ) {
      return true;
    }
    node = node.parentNode;
  }
  return false;
}

/**
 * The scaffold-pairing verdict for one changed story, or `undefined` to admit.
 *
 * Fails closed when either side has no scaffold to fingerprint. Two
 * `undefined`s are the absence of a pairing, never a successful one — the
 * defect in #795 was comparing them with `!==` and reading `false` as "these
 * pair". A scaffold that *differs* is paired: the shape change is carried
 * and reported by `drawingShapeChange` (#1382).
 */
function scaffoldPairingReason(
  originalTextBox: Element,
  revisedTextBox: Element,
  reason: string,
): string | undefined {
  if (
    hasAlternateContentAncestor(originalTextBox) ||
    hasAlternateContentAncestor(revisedTextBox)
  ) {
    return undefined;
  }
  if (
    scaffoldFingerprint(originalTextBox) === undefined ||
    scaffoldFingerprint(revisedTextBox) === undefined
  ) {
    return reason;
  }
  return undefined;
}

const DRAWING_CONTAINER_NAMES = new Set(['drawing', 'pict', 'object']);

/**
 * The run-level drawing container (`w:drawing`, `w:pict` or `w:object`) that
 * hosts a text-box story, whichever vocabulary (VML or DrawingML) sits
 * between the two.
 */
function drawingContainer(textBox: Element): Element | undefined {
  for (let node = textBox.parentNode; node?.nodeType === 1; node = node.parentNode) {
    const element = node as Element;
    if (element.namespaceURI !== OOXML.W_NS) continue;
    if (DRAWING_CONTAINER_NAMES.has(element.localName)) return element;
    if (['txbxContent', 'r', 'p', 'body'].includes(element.localName)) return undefined;
  }
  return undefined;
}

/** The text boxes a drawing container hosts directly, not those nested in their stories. */
function ownTextBoxes(container: Element): Element[] {
  return Array.from(container.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'))
    .filter((textBox) => {
      for (let node = textBox.parentNode; node && node !== container; node = node.parentNode) {
        const element = node as Element;
        if (element.namespaceURI === OOXML.W_NS && element.localName === 'txbxContent') return false;
      }
      return true;
    });
}

const DRAWING_GROUP_NAMES = new Set(['group', 'wgp', 'grpSp', 'wpc', 'lockedCanvas']);
const DRAWINGML_MAIN_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';

/**
 * Is the text box's shape the only shape its drawing draws? Anything else
 * the drawing holds — a VML or DrawingML group or canvas, another VML shape
 * beside the host (a `v:shapetype` template aside), a second `wp:anchor` or
 * `wp:inline`, or a second graphic object — is geometry a note naming this
 * box would not describe. Shapes inside the box's own story are its story's
 * business and do not count.
 */
function isSoleDrawingShape(textBox: Element, container: Element): boolean {
  for (let node = textBox.parentNode; node && node !== container; node = node.parentNode) {
    if (node.nodeType === 1 && DRAWING_GROUP_NAMES.has((node as Element).localName)) return false;
  }
  const children = directChildElements(container);
  if (container.localName === 'pict') {
    const host = nearestShape(textBox);
    return host !== undefined && host.parentNode === container &&
      children.every((child) =>
        child === host || (child.namespaceURI === VML_NS && child.localName === 'shapetype'));
  }
  if (container.localName !== 'drawing' || children.length !== 1) return false;
  const outsideStories = (element: Element): boolean => {
    for (let node = element.parentNode; node && node !== container; node = node.parentNode) {
      const ancestor = node as Element;
      if (ancestor.namespaceURI === OOXML.W_NS && ancestor.localName === 'txbxContent') return false;
    }
    return true;
  };
  const graphicData = Array.from(container.getElementsByTagNameNS(DRAWINGML_MAIN_NS, 'graphicData'))
    .filter(outsideStories);
  return graphicData.length === 1 && directChildElements(graphicData[0]!).length === 1;
}

/**
 * Do the drawings carry the same VML shape templates (`v:shapetype`)? A
 * template is shared by every shape whose `type` names it, inside the drawing
 * or anywhere else in the part, so carrying a changed template would reshape
 * boxes a note naming this box does not describe.
 */
function shapeTemplatesAgree(originalContainer: Element, revisedContainer: Element): boolean {
  const templates = (container: Element): string[] =>
    Array.from(container.getElementsByTagNameNS(VML_NS, 'shapetype')).map((template) => canonicalNode(template));
  const original = templates(originalContainer);
  const revised = templates(revisedContainer);
  return original.length === revised.length && original.every((template, index) => template === revised[index]);
}

const WORDPROCESSING_DRAWING_2010_NS =
  'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing';

/**
 * Editing-session identifiers Word rewrites without changing what a reader
 * sees: the DrawingML `wp14:anchorId`/`wp14:editId` and the VML `o:spid`.
 */
function isEditingSessionId(attribute: Attr): boolean {
  return (attribute.namespaceURI === WORDPROCESSING_DRAWING_2010_NS &&
      (attribute.localName === 'anchorId' || attribute.localName === 'editId')) ||
    (attribute.namespaceURI === OFFICE_VML_NS && attribute.localName === 'spid');
}

/**
 * The drawing with every story emptied: its shape, position, wrap and other
 * geometry, optionally without editing-session identifiers.
 */
function drawingShapeFingerprint(
  container: Element,
  { withoutEditingSessionIds = false }: { withoutEditingSessionIds?: boolean } = {},
): string {
  const clone = container.cloneNode(true) as Element;
  for (const textBox of Array.from(clone.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'))) {
    while (textBox.firstChild) textBox.removeChild(textBox.firstChild);
  }
  if (withoutEditingSessionIds) {
    for (const element of [clone, ...Array.from(clone.getElementsByTagName('*'))]) {
      for (const attribute of Array.from(element.attributes)) {
        if (isEditingSessionId(attribute)) element.removeAttributeNode(attribute);
      }
    }
  }
  return canonicalNode(clone);
}

interface DrawingShapeChange {
  originalContainer: Element;
  revisedContainer: Element;
  element: UnrepresentedDrawingChange['element'];
  name?: string;
  /**
   * False when the drawings differ only in editing-session identifiers: the
   * revised drawing is carried as for any shape change, but there is no
   * shape change to report.
   */
  visible: boolean;
}

/**
 * The shape change of a paired text box's drawing, or `undefined` when its
 * drawing (the run-level container with every story emptied) is unchanged.
 *
 * A text box's size, position and wrap live in its drawing — `wp:extent`,
 * `wp:positionH`/`wp:positionV` and the `wp:wrap*` choice of a DrawingML
 * `wp:anchor` or `wp:inline`, or the `style` and `w10:wrap` of a VML shape.
 * WordprocessingML defines revision markup for run, paragraph, section,
 * table and numbering properties only, so none of these can be tracked. When
 * the box's text also changed, the comparison tracks the text inside the box,
 * carries the revised drawing, and lists the drawing in
 * `unrepresentedChanges` (`drawing` scope).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @conformance ECMA-376 edition 5, Part 1 § 20.4.2.38
 * @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
 * @see https://github.com/UseJunior/safe-docx/issues/1382
 */
function drawingShapeChange(
  originalTextBox: Element,
  revisedTextBox: Element,
): DrawingShapeChange | undefined {
  const originalContainer = drawingContainer(originalTextBox);
  const revisedContainer = drawingContainer(revisedTextBox);
  if (!originalContainer || !revisedContainer) return undefined;
  if (drawingShapeFingerprint(originalContainer) === drawingShapeFingerprint(revisedContainer)) {
    return undefined;
  }
  const name = drawingName(revisedTextBox, revisedContainer);
  const visible =
    drawingShapeFingerprint(originalContainer, { withoutEditingSessionIds: true }) !==
    drawingShapeFingerprint(revisedContainer, { withoutEditingSessionIds: true });
  return {
    originalContainer,
    revisedContainer,
    element: revisedContainer.localName as UnrepresentedDrawingChange['element'],
    ...(name ? { name } : {}),
    visible,
  };
}

/**
 * `revisedContainer`'s drawing holding `originalContainer`'s stories, built in
 * the original's document, or `undefined` when the two host a different
 * number of text boxes.
 */
function originalStoriesInRevisedDrawing(
  originalContainer: Element,
  revisedContainer: Element,
): Element | undefined {
  const originalBoxes = ownTextBoxes(originalContainer);
  const aligned = originalContainer.ownerDocument!.importNode(revisedContainer, true) as Element;
  const alignedBoxes = ownTextBoxes(aligned);
  if (originalBoxes.length !== alignedBoxes.length) return undefined;
  alignedBoxes.forEach((textBox, index) => replaceChildren(textBox, originalBoxes[index]!));
  return aligned;
}

/**
 * Do the relationship ids the revised drawing names outside its stories mean
 * the same thing in the original document? Only then can the original side
 * carry the revised drawing without rebinding it.
 */
function drawingRelationshipsAgree(
  revisedContainer: Element,
  originalTargets: ReadonlyMap<string, string>,
  revisedTargets: ReadonlyMap<string, string>,
): boolean {
  const visit = (element: Element): boolean => {
    if (element.namespaceURI === OOXML.W_NS && element.localName === 'txbxContent') return true;
    for (const attribute of Array.from(element.attributes)) {
      if (!isRelationshipReference(attribute)) continue;
      const target = revisedTargets.get(attribute.value);
      if (target === undefined || originalTargets.get(attribute.value) !== target) return false;
    }
    return directChildElements(element).every(visit);
  };
  return visit(revisedContainer);
}

/**
 * The run-level element storing every copy of one visual box — its
 * `mc:AlternateContent` when the box is twinned, otherwise its drawing
 * container — or `undefined` when that element stores anything else: another
 * box, a second shape beside the box, or an `mc:AlternateContent` branch that
 * holds more than the box's drawing.
 */
function textBoxStorageRoot(copies: readonly Element[]): Element | undefined {
  let root: Element | undefined;
  for (const copy of copies) {
    const container = drawingContainer(copy);
    if (!container || ownTextBoxes(container).length !== 1 || !isSoleDrawingShape(copy, container)) {
      return undefined;
    }
    const branch = container.parentNode as Element | null;
    let candidate = container;
    if (
      branch?.nodeType === 1 &&
      branch.namespaceURI === MC_NAMESPACE &&
      (branch.localName === 'Choice' || branch.localName === 'Fallback')
    ) {
      const alternate = branch.parentNode as Element | null;
      if (
        alternate?.nodeType !== 1 ||
        alternate.namespaceURI !== MC_NAMESPACE ||
        alternate.localName !== 'AlternateContent'
      ) {
        return undefined;
      }
      candidate = alternate;
    }
    if (root !== undefined && root !== candidate) return undefined;
    root = candidate;
  }
  if (!root) return undefined;
  const stored = ownTextBoxes(root);
  if (stored.length !== copies.length || !stored.every((copy) => copies.includes(copy))) return undefined;
  if (root.namespaceURI === MC_NAMESPACE) {
    const branchesHoldOnlyTheBox = directChildElements(root).every((branch) => {
      const children = directChildElements(branch);
      return branch.namespaceURI === MC_NAMESPACE &&
        (branch.localName === 'Choice' || branch.localName === 'Fallback') &&
        children.length === 1 &&
        copies.some((copy) => drawingContainer(copy) === children[0]);
    });
    if (!branchesHoldOnlyTheBox) return undefined;
  }
  return root;
}

/** The drawing vocabulary a stored copy is written in: `drawing`, `pict` or `object`. */
function storageVocabulary(copy: Element): string | undefined {
  return drawingContainer(copy)?.localName;
}

/** The name a reader sees for a box's drawing: its DrawingML `wp:docPr/@name`, else its VML shape `id`. */
function drawingName(textBox: Element, container: Element): string | undefined {
  const insideStory = (element: Element): boolean => {
    for (let node = element.parentNode; node && node !== container; node = node.parentNode) {
      const ancestor = node as Element;
      if (ancestor.namespaceURI === OOXML.W_NS && ancestor.localName === 'txbxContent') return true;
    }
    return false;
  };
  const docPr = Array.from(
    container.getElementsByTagNameNS(WORDPROCESSING_DRAWING_NS, 'docPr'),
  ).find((candidate) => !insideStory(candidate));
  return docPr?.getAttribute('name') || nearestShape(textBox)?.getAttribute('id') || undefined;
}

/**
 * Can the original document carry `revisedRoot`'s VML shape templates? A
 * template the two drawings share must read the same, because every shape
 * whose `type` names it takes its geometry from it; a template only the
 * revised drawing defines must not redefine one the original defines
 * elsewhere.
 */
function storageTemplatesCarry(originalRoot: Element, revisedRoot: Element): boolean {
  const originalTemplates = Array.from(originalRoot.getElementsByTagNameNS(VML_NS, 'shapetype'));
  const revisedTemplates = Array.from(revisedRoot.getElementsByTagNameNS(VML_NS, 'shapetype'));
  const originalById = new Map(originalTemplates.map((template) => [template.getAttribute('id') ?? '', canonicalNode(template)]));
  const elsewhere = new Set(
    Array.from(originalRoot.ownerDocument!.getElementsByTagNameNS(VML_NS, 'shapetype'))
      .filter((template) => !originalTemplates.includes(template))
      .map((template) => template.getAttribute('id') ?? ''),
  );
  const revisedById = new Map(revisedTemplates.map((template) => [template.getAttribute('id') ?? '', canonicalNode(template)]));
  // A template the original drawing defines and the revised one drops must
  // not be named by any shape outside the drawing, which would lose its
  // geometry once the drawing is replaced.
  const namedOutside = new Set(
    Array.from(originalRoot.ownerDocument!.getElementsByTagName('*'))
      .filter((element) => !isWithinElement(element, originalRoot))
      .map((element) => element.getAttribute('type') ?? '')
      .filter((type) => type.startsWith('#'))
      .map((type) => type.slice(1)),
  );
  return revisedTemplates.every((template) => {
    const id = template.getAttribute('id') ?? '';
    const shared = originalById.get(id);
    return shared !== undefined ? shared === canonicalNode(template) : !elsewhere.has(id);
  }) && [...originalById].every(([id, template]) =>
    revisedById.get(id) === template || !namedOutside.has(id));
}

function isWithinElement(element: Element, container: Element): boolean {
  for (let node: Node | null = element; node; node = node.parentNode) {
    if (node === container) return true;
  }
  return false;
}


interface TextBoxStorageAlignment {
  /**
   * Put the revised storage around the original stories in the original
   * document: every stored copy takes the story of the original copy written
   * in the same vocabulary, or the original's only copy.
   */
  apply(): void;
  /** Every stored copy already reads the same on both sides. */
  textUnchanged: boolean;
  /**
   * A copy written in a vocabulary both sides store has a different drawing
   * (size, position, wrap), beyond Word's editing-session ids.
   */
  sharedChanged: boolean;
  /**
   * The drawing may read differently: `sharedChanged`, or a spelling (the
   * DrawingML or the VML one) was added or dropped, which nothing on the
   * other side can be compared with. Reported with the `drawing` scope.
   */
  visible: boolean;
  /** The revised drawing a reader sees, for a `drawing` entry. */
  renderedContainer: Element;
  name?: string;
}

/**
 * Align a box stored differently on the two sides — VML only, DrawingML only,
 * or both inside `mc:AlternateContent` — or `undefined` when its storage
 * cannot be carried across.
 *
 * Word reads the `mc:Choice` DrawingML copy and an older reader the
 * `mc:Fallback` VML copy, so a box that gained or lost a spelling is still one
 * box. The original side takes the revised storage around its own story, so
 * the outer comparison sees one unchanged anchor and every stored copy of the
 * box is compared with the original text: Word and an older reader show the
 * same tracked text. The storage moves only when it stores this box alone,
 * names relationships that mean the same in the original, neither brings nor
 * takes away a VML template another box relies on, and every stored copy on
 * each side says the same thing. A drawing change is `visible` when the
 * spelling both sides store changed, or when a spelling was added or dropped,
 * since the reader of that spelling may see a different drawing.
 *
 * @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
 * @conformance ECMA-376 edition 5, Part 1 § 20.4.2.38
 * @see https://github.com/UseJunior/safe-docx/issues/1383
 */
function textBoxStorageAlignment(
  originalCopies: readonly Element[],
  revisedCopies: readonly Element[],
  renderedRevisedCopy: Element,
  originalTargets: ReadonlyMap<string, string>,
  revisedTargets: ReadonlyMap<string, string>,
): TextBoxStorageAlignment | undefined {
  const originalRoot = textBoxStorageRoot(originalCopies);
  const revisedRoot = textBoxStorageRoot(revisedCopies);
  if (!originalRoot || !revisedRoot) return undefined;
  if (!drawingRelationshipsAgree(revisedRoot, originalTargets, revisedTargets)) return undefined;
  if (!storageTemplatesCarry(originalRoot, revisedRoot)) return undefined;
  // Copies of one box that say different things are different boxes to
  // different readers; carrying one copy's story into the other spelling
  // would change what one of them showed.
  const consistent = (copies: readonly Element[]): boolean =>
    new Set(copies.map((copy) => canonicalNode(copy))).size === 1;
  if (!consistent(originalCopies) || !consistent(revisedCopies)) return undefined;
  const sameVocabulary = (revisedCopy: Element): Element | undefined =>
    originalCopies.find((copy) => storageVocabulary(copy) === storageVocabulary(revisedCopy));
  if (!revisedCopies.some((copy) => sameVocabulary(copy) !== undefined)) return undefined;
  const source = (revisedCopy: Element): Element =>
    sameVocabulary(revisedCopy) ?? originalCopies[0]!;
  const textUnchanged = revisedCopies.every((copy) =>
    canonicalNode(copy) === canonicalNode(source(copy)) &&
    relationshipClosureFingerprint(copy, revisedTargets) ===
      relationshipClosureFingerprint(source(copy), originalTargets));
  // The spelling both sides store is compared directly. A spelling only one
  // side stores cannot be compared with anything: no rule maps every
  // DrawingML property (placement, z-order, rotation, fill, ...) onto VML, so
  // the reader that renders it may see a different drawing. Gaining or
  // losing a spelling is therefore reported as a drawing change, never
  // assumed to be a faithful re-save.
  const sharedChanged = revisedCopies.some((copy) => {
    const original = sameVocabulary(copy);
    return original !== undefined &&
      drawingShapeFingerprint(drawingContainer(original)!, { withoutEditingSessionIds: true }) !==
        drawingShapeFingerprint(drawingContainer(copy)!, { withoutEditingSessionIds: true });
  });
  const vocabularies = (copies: readonly Element[]): string =>
    [...new Set(copies.map((copy) => storageVocabulary(copy)))].sort().join('|');
  const spellingChanged = vocabularies(originalCopies) !== vocabularies(revisedCopies);
  const renderedContainer = drawingContainer(renderedRevisedCopy)!;
  const name = drawingName(renderedRevisedCopy, renderedContainer) ??
    revisedCopies.map((copy) => drawingName(copy, drawingContainer(copy)!)).find((candidate) => candidate);
  return {
    apply: () => {
      const document = originalRoot.ownerDocument!;
      const aligned = document.importNode(revisedRoot, true) as Element;
      const alignedCopies = ownTextBoxes(aligned);
      alignedCopies.forEach((copy, index) => replaceChildren(copy, source(revisedCopies[index]!)));
      copyNamespaceDeclarations(revisedRoot.ownerDocument!.documentElement, document.documentElement);
      originalRoot.parentNode!.replaceChild(aligned, originalRoot);
    },
    textUnchanged,
    sharedChanged,
    visible: sharedChanged || spellingChanged,
    renderedContainer,
    ...(name ? { name } : {}),
  };
}

/**
 * Why a text-box story cannot be compared as a story, or `undefined` to admit.
 *
 * Pictures (`w:pict`, `w:drawing`) and embedded objects (`w:object`) inside a
 * story are admitted: the story comparison carries each one as an atomic leaf,
 * so an unchanged picture passes through untouched and a changed one is a
 * tracked deletion plus insertion of its run, like any other atomic leaf
 * (#1380). A body story holding a nested text box is admitted too: the nested
 * box is compared as a story of its own (see `prepareTextBoxStoryComparison`).
 * Part 4 § 14.9.1.1 and Part 1 § 20.4.2.38 call such nesting non-conformant,
 * but a document that carries it still deserves a redline rather than an
 * abort. A header or footer story still refuses nesting, because its stories
 * are spliced back by raw position, which a nested box would shift.
 *
 * Footnote and endnote references stay refused here. A comment anchor is
 * admitted where `allowCommentReferences` is set, which a body text box is:
 * its range and reference stay in the compared story and the pipeline merges
 * the comment's definition from that story's comparison
 * (`mergeTextBoxStoryComments`, #1385). A header or footer story still
 * refuses one; its comment merge is not wired.
 *
 * @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
 * @conformance ECMA-376 edition 5, Part 1 § 20.4.2.38
 * @see https://github.com/UseJunior/safe-docx/issues/1380
 */
function unsupportedStoryReason(
  textBox: Element,
  {
    allowNestedTextBoxes = false,
    allowCommentReferences = false,
  }: { allowNestedTextBoxes?: boolean; allowCommentReferences?: boolean } = {},
): string | undefined {
  if (
    !allowNestedTextBoxes &&
    textBox.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent').length > 0
  ) {
    return 'nested text boxes are not supported';
  }

  const unsupportedReferences = new Set([
    ...(allowCommentReferences ? [] : ['commentReference']),
    'endnoteReference',
    'footnoteReference',
  ]);
  for (const element of Array.from(textBox.getElementsByTagName('*'))) {
    if (
      element.namespaceURI === OOXML.W_NS &&
      unsupportedReferences.has(element.localName)
    ) {
      return `nested ${element.tagName} is not supported in this story slice`;
    }
  }
  return undefined;
}

interface RelationshipEntry {
  type: string;
  target: string;
  targetMode: string;
}

function relationshipEntries(
  relationshipsXml: string | null,
): Map<string, RelationshipEntry> {
  const entries = new Map<string, RelationshipEntry>();
  if (!relationshipsXml) return entries;
  const document = parseXml(relationshipsXml);
  // By namespace and local name, as a package reader resolves them: a
  // prefixed `<pr:Relationship>` is as real as an unprefixed one, and missing
  // it would leave a reachable payload out of the closure (round-4 review of
  // #1380).
  for (const relationship of Array.from(
    document.getElementsByTagNameNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship'),
  )) {
    const id = relationship.getAttribute('Id');
    if (!id) continue;
    entries.set(id, {
      type: relationship.getAttribute('Type') ?? '',
      target: relationship.getAttribute('Target') ?? '',
      targetMode: relationship.getAttribute('TargetMode') ?? '',
    });
  }
  return entries;
}

function relationshipSemantics({ type, target, targetMode }: RelationshipEntry): string {
  return [type, target, targetMode].join('|');
}

function relationshipTargets(
  relationshipsXml: string | null,
): Map<string, string> {
  return new Map(
    [...relationshipEntries(relationshipsXml)].map(([id, entry]) => [
      id,
      relationshipSemantics(entry),
    ]),
  );
}

/**
 * Does this attribute hold a relationship id of its part? Every `r:*`
 * attribute does, and so does `o:relid`, the relationship id a VML picture's
 * `v:imagedata` may name its image by (vml-officeDrawing.xsd types it
 * `r:ST_RelationshipId`). A text box may hold such a picture since #1380, so
 * the closure check and the story remap read both spellings; missing
 * `o:relid` would let a picture swap through unseen.
 *
 * @conformance ECMA-376 edition 5, Part 4 § 19.1.2.11
 * @see https://github.com/UseJunior/safe-docx/issues/1380
 */
function isRelationshipReference(attribute: Attr): boolean {
  return attribute.namespaceURI === RELATIONSHIPS_NS
    || (attribute.namespaceURI === OFFICE_VML_NS && attribute.localName === 'relid');
}

function relationshipClosureFingerprint(
  textBox: Element,
  targets: ReadonlyMap<string, string>,
): string | undefined {
  const references: string[] = [];
  for (const element of [textBox, ...Array.from(textBox.getElementsByTagName('*'))]) {
    for (const attribute of Array.from(element.attributes)) {
      if (!isRelationshipReference(attribute)) continue;
      const target = targets.get(attribute.value);
      if (!target) return undefined;
      references.push(
        `{${element.namespaceURI ?? ''}}${element.localName}|${attribute.localName}|${target}`,
      );
    }
  }
  return references.join('\n');
}

/**
 * Relationship identifiers are local to their owning OPC part. Nested story
 * comparison temporarily promotes a header/footer text box to document.xml,
 * whose tagged publication may canonicalize an equivalent hyperlink to a
 * different id. Translate those temporary ids back through what each
 * relationship reaches before splicing the story into its real owner: its
 * type and external target, or for an internal target its payload (the part's
 * bytes and everything its own relationships reach), so a target path that
 * names different bytes in the owner's package is not mistaken for the same
 * picture.
 *
 * A relationship the owner does not yet declare is imported into the owner's
 * own relationship part under an id free there: the original target of a
 * retargeted hyperlink, which only the tracked deletion still names, or a
 * relationship the outer comparison never saw because the story was cut out
 * of it. A footer story's relationships therefore land in the footer's
 * `.rels`, never in `document.xml.rels`. An external target needs only the
 * relationship; an internal one brings its part along.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.3
 * @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
 * @conformance ECMA-376 edition 5, Part 2 § 6.5.2.3
 * @see https://github.com/UseJunior/safe-docx/issues/713
 * @see https://github.com/UseJunior/safe-docx/issues/1381
 */
async function remapComparedStoryRelationshipIds(
  storyArchive: DocxArchive,
  outerArchive: DocxArchive,
  ownerPartPath: string,
  storyBody: Element,
  visualIndex: number,
): Promise<void> {
  const ownerRelationshipsPath = owningRelationshipsPath(ownerPartPath);
  const [temporaryRelationships, ownerRelationships] = await Promise.all([
    storyArchive.getFile('word/_rels/document.xml.rels'),
    outerArchive.getFile(ownerRelationshipsPath),
  ]);
  const temporaryEntries = relationshipEntries(temporaryRelationships);
  const ownerEntries = relationshipEntries(ownerRelationships);
  const storyPayloads = new PayloadFingerprints(storyArchive);
  const ownerPayloads = new PayloadFingerprints(outerArchive);
  // Payload key -> owner id, for ids already resolved or imported here.
  const ownerIdByPayload = new Map<string, string>();
  const findOwnerId = async (entry: RelationshipEntry, payload: string): Promise<string | undefined> => {
    const known = ownerIdByPayload.get(payload);
    if (known) return known;
    for (const [id, candidate] of ownerEntries) {
      if (candidate.type !== entry.type) continue;
      if ((candidate.targetMode === 'External') !== (entry.targetMode === 'External')) continue;
      if (await ownerPayloads.payloadOf(ownerPartPath, id) !== payload) continue;
      ownerIdByPayload.set(payload, id);
      return id;
    }
    return undefined;
  };
  let ownerDocument: Document | undefined;
  let nextOrdinal = 1;
  const allocateOwnerId = (): string => {
    let candidate = `rId${nextOrdinal++}`;
    while (ownerEntries.has(candidate)) candidate = `rId${nextOrdinal++}`;
    return candidate;
  };

  for (const element of [storyBody, ...Array.from(storyBody.getElementsByTagName('*'))]) {
    for (const attribute of Array.from(element.attributes)) {
      if (!isRelationshipReference(attribute)) continue;
      const entry = temporaryEntries.get(attribute.value);
      if (!entry) {
        throw new UnsupportedTextBoxRevisionError([{
          index: visualIndex,
          partPath: ownerPartPath,
          reason: 'the compared text-box story relationship closure could not be rebound to its owner',
        }]);
      }
      // The story's relationship table was promoted to word/document.xml with
      // its internal targets rebased onto word/ (`promotedStoryRelationshipsXml`).
      const payload = await storyPayloads.payloadOf('word/document.xml', attribute.value);
      let ownerId = await findOwnerId(entry, payload);
      if (!ownerId) {
        const { type, targetMode } = entry;
        const ownerTarget = await importRelationshipTarget(
          storyArchive,
          'word/document.xml',
          { target: entry.target, targetMode: targetMode || null },
          outerArchive,
          ownerPartPath,
        );
        ownerDocument ??= parseXml(
          ownerRelationships ?? `<Relationships xmlns="${PACKAGE_RELATIONSHIPS_NS}"/>`,
        );
        ownerId = allocateOwnerId();
        const relationship = ownerDocument.createElementNS(
          PACKAGE_RELATIONSHIPS_NS,
          'Relationship',
        );
        relationship.setAttribute('Id', ownerId);
        relationship.setAttribute('Type', type);
        relationship.setAttribute('Target', ownerTarget);
        if (targetMode) relationship.setAttribute('TargetMode', targetMode);
        ownerDocument.documentElement.appendChild(relationship);
        ownerEntries.set(ownerId, { type, target: ownerTarget, targetMode });
        ownerIdByPayload.set(payload, ownerId);
      }
      attribute.value = ownerId;
    }
  }
  if (ownerDocument) {
    outerArchive.setFile(ownerRelationshipsPath, serializer.serializeToString(ownerDocument));
  }
}

/**
 * A story document whose body is `textBox`'s current content, inside the
 * scaffold of `documentXml`. The box is read as it stands, so a nested box
 * already replaced by its placeholder stays a placeholder (#1380).
 */
function storyDocumentXmlFromTextBox(documentXml: string, textBox: Element): string {
  const document = parseXml(documentXml);
  const body = document.getElementsByTagNameNS(OOXML.W_NS, 'body').item(0);
  if (!body) throw new Error('Could not isolate a w:txbxContent story');
  replaceChildren(body, textBox);
  return serializer.serializeToString(document);
}

function storyDocumentXmlFromPart(
  documentXml: string,
  partXml: string,
  textBoxIndex: number,
): string {
  const document = parseXml(documentXml);
  const body = document.getElementsByTagNameNS(OOXML.W_NS, 'body').item(0);
  const part = parseXml(partXml);
  const textBox = part
    .getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')
    .item(textBoxIndex);
  if (!body || !textBox) {
    throw new Error(`Could not isolate ancillary w:txbxContent[${textBoxIndex}]`);
  }
  replaceChildren(body, textBox);
  return serializer.serializeToString(document);
}

function copyNamespaceDeclarations(source: Element, target: Element): void {
  for (let index = 0; index < source.attributes.length; index += 1) {
    const attribute = source.attributes.item(index);
    if (
      attribute &&
      (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:')) &&
      !target.hasAttribute(attribute.name)
    ) {
      target.setAttribute(attribute.name, attribute.value);
    }
  }
}

function storyDocumentXmlFromPartRoot(
  documentXml: string,
  partXml: string | null,
): string {
  const document = parseXml(documentXml);
  const body = document.getElementsByTagNameNS(OOXML.W_NS, 'body').item(0);
  if (!body) throw new Error('Could not isolate relationship-selected story');
  while (body.firstChild) body.removeChild(body.firstChild);
  if (partXml) {
    const part = parseXml(partXml);
    copyNamespaceDeclarations(part.documentElement, document.documentElement);
    // The story is read under its own part's mc:Ignorable. The main
    // document's list may differ between the two packages while the parts'
    // agree, which would read as a story difference (#1984).
    document.documentElement.removeAttributeNS(MC_NAMESPACE, 'Ignorable');
    const ignorable = part.documentElement.getAttributeNodeNS(MC_NAMESPACE, 'Ignorable');
    if (ignorable) document.documentElement.setAttributeNS(MC_NAMESPACE, ignorable.name, ignorable.value);
    for (const child of Array.from(part.documentElement.childNodes)) {
      body.appendChild(document.importNode(child, true));
    }
  }
  return serializer.serializeToString(document);
}

function partXmlWithRevisedTextBoxes(
  originalPartXml: string,
  revisedPartXml: string,
): string {
  const original = parseXml(originalPartXml);
  const revised = parseXml(revisedPartXml);
  const originalBoxes = Array.from(
    original.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
  );
  const revisedBoxes = Array.from(
    revised.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
  );
  if (originalBoxes.length !== revisedBoxes.length) return originalPartXml;
  for (let index = 0; index < originalBoxes.length; index += 1) {
    replaceChildren(originalBoxes[index]!, revisedBoxes[index]!);
  }
  return serializer.serializeToString(original);
}

/**
 * `originalPartXml` with the drawing of each listed text box (by raw
 * position) replaced by its revised drawing around the original stories, or
 * `undefined` when a drawing hosts a different number of stories on the two
 * sides.
 */
function partXmlWithRevisedDrawings(
  originalPartXml: string,
  revisedPartXml: string,
  rawIndexes: readonly number[],
): string | undefined {
  const original = parseXml(originalPartXml);
  const revised = parseXml(revisedPartXml);
  for (const rawIndex of rawIndexes) {
    const originalBox = original.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent').item(rawIndex);
    const revisedBox = revised.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent').item(rawIndex);
    const originalContainer = originalBox ? drawingContainer(originalBox) : undefined;
    const revisedContainer = revisedBox ? drawingContainer(revisedBox) : undefined;
    if (!originalContainer || !revisedContainer) return undefined;
    const aligned = originalStoriesInRevisedDrawing(originalContainer, revisedContainer);
    if (!aligned) return undefined;
    originalContainer.parentNode!.replaceChild(aligned, originalContainer);
  }
  return serializer.serializeToString(original);
}

/**
 * `ownerPartPath`'s relationship table as the main document part's, for a
 * story promoted to `word/document.xml` for comparison. Relationship targets
 * are relative to the part that owns them (Part 2 §6.5.3.4), so an internal
 * target of a part stored outside `word/` (`word/headers/footer.xml` naming
 * `../media/logo.png`) is rebased onto `word/` to keep naming the same part
 * inside the story package; parts in `word/` are carried as they are.
 *
 * @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
 * @see https://github.com/UseJunior/safe-docx/issues/1381
 */
function promotedStoryRelationshipsXml(
  relationshipsXml: string | null,
  ownerPartPath: string,
): string {
  if (!relationshipsXml) return `<Relationships xmlns="${PACKAGE_RELATIONSHIPS_NS}"/>`;
  if (posix.dirname(ownerPartPath) === 'word') return relationshipsXml;
  const document = parseXml(relationshipsXml);
  for (const relationship of Array.from(
    document.getElementsByTagNameNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship'),
  )) {
    const target = relationship.getAttribute('Target');
    if (!target || !leadsToPackagePart(target, relationship.getAttribute('TargetMode'))) continue;
    relationship.setAttribute(
      'Target',
      posix.relative('word', resolvePartPath(ownerPartPath, target))
        .split('/')
        .map((segment) => (segment === '..' ? segment : encodeURIComponent(segment)))
        .join('/'),
    );
  }
  return serializer.serializeToString(document);
}

interface SelectedAncillaryStory {
  targetPath: string;
  kind: 'header' | 'footer';
  bindings: SectPrBinding[];
  xml: string;
  relationshipsXml: string | null;
  textBoxes: Element[];
  canonical: string;
  /** `canonical` without Word's save ids (`storyContentKey`). */
  contentKey: string;
  scaffold: string;
  ordinaryContent: string;
  bindingClosure: string;
}

interface SelectedAncillaryState {
  documentXml: string;
  bindingAuditValid: boolean;
  sectionCount: number;
  settingsSignature: string;
  auditBindings: SectPrBinding[];
  stories: SelectedAncillaryStory[];
  /** The part each section shows per kind and role, after inheritance. */
  effectiveBindings?: EffectiveStoryBindings;
}

interface PairedAncillaryStory {
  id: string;
  original: SelectedAncillaryStory;
  revised: SelectedAncillaryStory;
  bindingClosureMatched: boolean;
  /** Paired through the section alignment of a changed section topology. */
  sectionAligned: boolean;
}

/**
 * Whether the two stories of a pair are shown in corresponding places, so
 * the revised part can carry the pair's redline: the same slots of a matched
 * section topology, or the aligned pages of a changed one.
 */
function storiesShareSlots(pair: PairedAncillaryStory, topologyMatches: boolean): boolean {
  return (topologyMatches && pair.bindingClosureMatched) || pair.sectionAligned;
}

function partTextBoxes(xml: string): Element[] {
  const document = parseXml(xml);
  return Array.from(
    document.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
  ) as Element[];
}

function partVisualTextBoxOrdinals(xml: string): number[] {
  return visualTextBoxOrdinals(parseXml(xml));
}

/**
 * The first raw position at which two documents disagree about how their text
 * boxes are stored, or `undefined` when the two storage shapes correspond.
 *
 * Text-box stories are paired by raw position, and the raw-count check alone
 * does not make that pairing sound: two plain VML boxes and one twinned
 * `mc:AlternateContent` box both store two `w:txbxContent` elements, so equal
 * counts can still mean raw position 1 is the second visible box on one side
 * and the unrendered copy of the first on the other. Comparing the raw→visual
 * maps element-wise is exactly the condition that forecloses it.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/794
 */
function divergentStorageShapePosition(
  original: readonly number[],
  revised: readonly number[],
): number | undefined {
  const length = Math.max(original.length, revised.length);
  for (let index = 0; index < length; index += 1) {
    if (original[index] !== revised[index]) return index;
  }
  return undefined;
}

const DIVERGENT_STORAGE_SHAPE_REASON =
  'the text-box storage shape differs between the documents ' +
  '(mc:AlternateContent branches do not correspond)';

/**
 * A header or footer in canonical form without the ids Word gives paragraphs
 * and runs when it saves a file, so that an unchanged story saved again has
 * the key of its original.
 */
function storyContentKey(root: Element): string {
  const copy = root.cloneNode(true) as Element;
  removeWordSaveIds(copy);
  return canonicalNode(copy);
}

function partScaffoldFingerprint(xml: string): string {
  const document = parseXml(xml);
  const root = document.documentElement.cloneNode(true) as Element;
  for (const textBox of Array.from(
    root.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
  )) {
    while (textBox.firstChild) textBox.removeChild(textBox.firstChild);
  }
  for (const propertyName of ['rPr', 'pPr']) {
    const properties = Array.from(
      root.getElementsByTagNameNS(OOXML.W_NS, propertyName),
    ).reverse();
    for (const property of properties) {
      if (
        property.attributes.length === 0 &&
        directChildElements(property).length === 0 &&
        !(property.textContent ?? '').trim()
      ) {
        property.parentNode?.removeChild(property);
      }
    }
  }
  return canonicalNode(root);
}

function hasAncestor(element: Element, localName: string): boolean {
  for (let current = element.parentElement; current; current = current.parentElement) {
    if (current.namespaceURI === OOXML.W_NS && current.localName === localName) return true;
  }
  return false;
}

/**
 * Blank the text of ordinary paragraphs outside field results, with their runs
 * in one form for any division, so that the scaffold does not depend on where
 * a redline or an input divides them (#1979). With `textMayChange`, for two
 * stories whose text is still to be compared, a run that then shows nothing
 * goes, and so does one that repeats the run before it.
 */
function blankOrdinaryParagraphText(root: Element, textMayChange: boolean): void {
  for (const paragraph of Array.from(root.getElementsByTagNameNS(OOXML.W_NS, 'p'))) {
    if (hasAncestor(paragraph, 'txbxContent')) continue;
    const holders = new Set(Array.from(paragraph.getElementsByTagNameNS(OOXML.W_NS, 'r')).map((run) => run.parentNode as Element));
    holders.forEach(canonicalizeRuns);
    let complexFieldDepth = 0;
    for (const element of Array.from(paragraph.getElementsByTagName('*'))) {
      if (element.namespaceURI !== OOXML.W_NS) continue;
      if (element.localName === 'fldChar') {
        const type = element.getAttributeNS(OOXML.W_NS, 'fldCharType')
          ?? element.getAttribute('w:fldCharType')
          ?? element.getAttribute('fldCharType');
        if (type === 'begin') complexFieldDepth += 1;
        else if (type === 'end') complexFieldDepth = Math.max(0, complexFieldDepth - 1);
        continue;
      }
      if (
        (element.localName === 't' || element.localName === 'delText')
        && complexFieldDepth === 0
        && !hasAncestor(element, 'fldSimple')
      ) {
        element.parentNode?.removeChild(element);
      }
    }
    if (!textMayChange) continue;
    for (const holder of holders) {
      let previousSignature: string | null = null;
      for (const child of directChildElements(holder)) {
        if (!isWordElement(child, 'r')) {
          previousSignature = null;
          continue;
        }
        const signature = canonicalNode(child);
        if (directChildElements(child).length === 0 || signature === previousSignature) holder.removeChild(child);
        else previousSignature = signature;
      }
    }
  }
}

function admittedPlainParagraphForScaffold(paragraph: Element): boolean {
  const parent = paragraph.parentElement;
  if (
    !parent
    || parent.namespaceURI !== OOXML.W_NS
    || !['hdr', 'ftr', 'tc'].includes(parent.localName)
  ) return false;
  if (parent.localName === 'tc' && hasAncestor(parent, 'tc')) return false;
  const unsupported = new Set([
    'drawing',
    'pict',
    'sdt',
    'txbxContent',
    'object',
    'commentReference',
    'footnoteReference',
    'endnoteReference',
    'fldChar',
    'fldSimple',
    'instrText',
  ]);
  for (const element of Array.from(paragraph.getElementsByTagName('*'))) {
    if (
      (element.namespaceURI === OOXML.W_NS && unsupported.has(element.localName))
      || (element.namespaceURI === MC_NAMESPACE && element.localName === 'AlternateContent')
    ) return false;
  }
  return true;
}

/**
 * Fingerprint the selected-story structure while excluding only ordinary
 * paragraph text and nested text-box stories, which are compared separately.
 * Field instructions and cached field results remain part of the scaffold.
 *
 * With `ignoreTrackableFormatting`, the run and paragraph properties of the
 * paragraphs that stay in the scaffold (those holding a field, a content
 * control or a drawing) are left out too: the story comparison carries a
 * change to them as `w:rPrChange` / `w:pPrChange`, exactly as for a plain
 * paragraph. A paragraph whose mark is already inserted, deleted or moved
 * keeps its properties (see `removeTrackableFormatting`). Only the eligibility gates
 * use it; the projection inventory keeps
 * the properties, so a formatting change the comparison dropped still fails
 * the projection check.
 *
 * With `ignoreTrackableRows`, a row of a table placed directly in the story
 * is left out when every paragraph in it is an admitted plain paragraph and
 * the row carries no revision record: the story comparison tracks such a row
 * when it is inserted or deleted with `w:trPr/w:ins` or `w:trPr/w:del`, as in
 * the main body, under the same table-topology guard. A row holding a field,
 * a content control, a drawing, a nested table or table-property exceptions
 * stays in the scaffold, so inserting or deleting it is still listed. Only the
 * lifecycle eligibility gate uses it; the ordinary-story gates pair the two
 * stories' rows instead (`ordinaryStoryScaffoldsMatch`), which also admits an
 * inserted or deleted row holding a field, a content control, range markup or
 * a nested table.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @see https://github.com/UseJunior/safe-docx/issues/998
 * @see https://github.com/UseJunior/safe-docx/issues/1392
 * @see https://github.com/UseJunior/safe-docx/issues/1393
 */
function ordinaryStoryScaffoldFingerprint(
  xml: string,
  options: { ignoreTrackableFormatting?: boolean; ignoreTrackableRows?: boolean } = {},
): string {
  return canonicalNode(ordinaryStoryScaffoldRoot(xml, options));
}

/** The scaffold `ordinaryStoryScaffoldFingerprint` canonicalizes, as an element tree. */
function ordinaryStoryScaffoldRoot(
  xml: string,
  options: { ignoreTrackableFormatting?: boolean; ignoreTrackableRows?: boolean } = {},
): Element {
  const document = parseXml(xml);
  const root = document.documentElement.cloneNode(true) as Element;
  removeFormattingWhitespace(root);
  removeWordSaveMarkers(root);
  removeWordSaveIds(root);
  // Markdoc's package-wide _bk_ reservation marks admitted side paragraphs.
  // Exclude matched internal pairs wherever they occur in this selected part;
  // foreign-named bookmarks and all non-bookmark scaffold remain significant.
  const internalBookmarkIds = new Set<string>();
  for (const start of Array.from(root.getElementsByTagNameNS(OOXML.W_NS, 'bookmarkStart'))) {
    const name = start.getAttributeNS(OOXML.W_NS, 'name') ?? start.getAttribute('w:name') ?? '';
    if (!name.startsWith('_bk_')) continue;
    const id = start.getAttributeNS(OOXML.W_NS, 'id') ?? start.getAttribute('w:id');
    if (id) internalBookmarkIds.add(id);
    start.parentNode?.removeChild(start);
  }
  for (const end of Array.from(root.getElementsByTagNameNS(OOXML.W_NS, 'bookmarkEnd'))) {
    const id = end.getAttributeNS(OOXML.W_NS, 'id') ?? end.getAttribute('w:id');
    if (id && internalBookmarkIds.has(id)) end.parentNode?.removeChild(end);
  }
  for (const textBox of Array.from(root.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'))) {
    while (textBox.firstChild) textBox.removeChild(textBox.firstChild);
  }
  for (const paragraph of Array.from(root.getElementsByTagNameNS(OOXML.W_NS, 'p')).reverse()) {
    if (admittedPlainParagraphForScaffold(paragraph)) paragraph.parentNode?.removeChild(paragraph);
  }
  if (options.ignoreTrackableRows) removeTrackableRows(root);
  if (options.ignoreTrackableFormatting) removeTrackableFormatting(root);
  removeEmptyFormattingProperties(root);
  blankOrdinaryParagraphText(root, options.ignoreTrackableFormatting ?? false);
  return root;
}

/**
 * Drop `w:rPr` / `w:pPr` elements that hold nothing: an empty property element
 * applies no formatting, so it reads the same as no element. Rejecting a
 * `w:rPrChange` whose recorded properties were empty leaves one behind.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.28
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.26
 */
function removeEmptyFormattingProperties(root: Element): void {
  for (const propertyName of ['rPr', 'pPr']) {
    for (const property of Array.from(root.getElementsByTagNameNS(OOXML.W_NS, propertyName)).reverse()) {
      if (property.attributes.length === 0 && property.childNodes.length === 0) {
        property.parentNode?.removeChild(property);
      }
    }
  }
}

/** Revision records a table row can already carry in its row, cell or exception properties. */
const ROW_REVISION_RECORDS = new Set([
  'ins',
  'del',
  'trPrChange',
  'tcPrChange',
  'tblPrExChange',
  'cellIns',
  'cellDel',
  'cellMerge',
]);

/**
 * Remove each row of a table placed directly in the story root whose
 * paragraphs were all removed as admitted plain paragraphs and which carries
 * no revision record, so a story whose tables differ only by such rows reads
 * as the same scaffold. Rows inside a nested table, a content control or a
 * text box are not touched. A row beside a text box is removed like any
 * other: the story comparison holds it to the table-topology guard, and a
 * part whose story the guard refuses is listed, never compared on the
 * unguarded path (#1469). A row with anything besides its row properties
 * and cells of plain paragraphs stays too: a cell-level content control or custom XML
 * element, range markup, a nested table, or table-property exceptions
 * (`w:tblPrEx`, whose `w:tblPrExChange` docx-core's Reject All does not
 * restore), so a change to it is listed.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 */
function removeTrackableRows(root: Element): void {
  for (const table of directChildElements(root)) {
    if (!isWordElement(table, 'tbl')) continue;
    for (const row of directChildElements(table)) {
      if (isWordElement(row, 'tr') && isPlainTrackableRow(row)) table.removeChild(row);
    }
  }
}

/**
 * Whether a scaffold row holds only row properties and cells left holding
 * nothing but their cell properties (their paragraphs were all removed as
 * admitted plain paragraphs), and carries no revision record: a cell-level
 * content control, custom XML, table-property exceptions, range markup or a
 * nested table keeps the row.
 */
function isPlainTrackableRow(row: Element): boolean {
  return directChildElements(row).every((child) =>
    isWordElement(child, 'trPr')
    || (isWordElement(child, 'tc') && directChildElements(child).every((part) => isWordElement(part, 'tcPr'))))
    && !rowCarriesRevision(row);
}

/**
 * The eligibility gates' scaffold: formatting the story comparison tracks,
 * and plain table rows it tracks as inserted or deleted, are not scaffold.
 */
const trackableFormatting = { ignoreTrackableFormatting: true, ignoreTrackableRows: true } as const;

/**
 * Content a row tracked as a whole-row insertion or deletion may not hold: a
 * drawing or text box (rare elements, which stay listed with their story),
 * table-property exceptions (docx-core's Reject All does not restore a
 * `w:tblPrExChange`), and note or comment anchors, which a header or footer
 * cannot carry.
 */
const UNTRACKABLE_ROW_CONTENT = new Set([
  'drawing',
  'pict',
  'object',
  'txbxContent',
  'tblPrEx',
  'commentRangeStart',
  'commentRangeEnd',
  'commentReference',
  'footnoteReference',
  'endnoteReference',
]);

const isWordElement = (element: Element, ...localNames: string[]): boolean =>
  element.namespaceURI === OOXML.W_NS && localNames.includes(element.localName);

/** Whether a row, or anything in it, already carries a revision record. */
function rowCarriesRevision(row: Element): boolean {
  return Array.from(row.getElementsByTagNameNS(OOXML.W_NS, '*'))
    .some((element) => ROW_REVISION_RECORDS.has(element.localName));
}

/**
 * Whether the story comparison can track a scaffold row as a whole-row
 * insertion or deletion: it holds only row properties and cells, each cell
 * possibly inside a cell-level content control, carries no revision record
 * and holds none of `UNTRACKABLE_ROW_CONTENT`. Its cells may hold fields,
 * content controls, range markup and nested tables. A cell-level custom XML
 * element or row-level range markup keeps the row, so a change to it is
 * listed. The whole-row marker never wraps a cell: a cell-level content
 * control goes with its row, and the revisions on its cells' content sit
 * inside the cells.
 */
function isTrackableScaffoldRow(row: Element): boolean {
  // A cell-level control holds cells or further cell-level controls (§17.5.2.33).
  const cellLevelControl = (child: Element): boolean => isWordElement(child, 'sdt')
    && directChildElements(child).every((part) => isWordElement(part, 'sdtPr', 'sdtEndPr')
      || (isWordElement(part, 'sdtContent')
        && directChildElements(part).every((cell) => isWordElement(cell, 'tc') || cellLevelControl(cell))));
  if (!directChildElements(row).every((child) => isWordElement(child, 'trPr', 'tc') || cellLevelControl(child))) return false;
  if (rowCarriesRevision(row)) return false;
  return !Array.from(row.getElementsByTagName('*')).some((element) =>
    (element.namespaceURI === MC_NAMESPACE && element.localName === 'AlternateContent')
    || (element.namespaceURI === OOXML.W_NS && UNTRACKABLE_ROW_CONTENT.has(element.localName)));
}

/**
 * Whether a trackable scaffold row holds only fields beyond plain paragraphs:
 * no content control, custom XML, nested table or cell-level range markup.
 * Should the story comparison pair such a row with a row of plain paragraphs,
 * it tracks the field as inserted or deleted run content inside the paired
 * cells. A row holding the others must not be paired with a different row: a
 * content control inserted into a kept cell leaves its emptied shell after
 * Reject All, and its properties have no revision record.
 */
function holdsOnlyFieldScaffold(row: Element): boolean {
  if (Array.from(row.getElementsByTagNameNS(OOXML.W_NS, '*'))
    .some((element) => isWordElement(element, 'sdt', 'customXml', 'tbl'))) return false;
  return directChildElements(row)
    .filter((child) => isWordElement(child, 'tc'))
    .every((cell) => directChildElements(cell).every((part) => isWordElement(part, 'tcPr', 'p')));
}

/**
 * Remove, from the scaffolds of two stories, the rows of each table placed
 * directly in the story that the story comparison tracks as whole-row
 * insertions or deletions. Each table's rows are paired with the matching
 * table's by their longest common subsequence of identical scaffold rows; a
 * paired row stays, so a kept row whose field instruction, content-control
 * properties or bookmarks changed still reads as a scaffold change. An
 * unpaired row is removed when:
 *
 * - it holds only plain paragraphs and carries no revision record (#1393); or
 * - it is a trackable scaffold row (`isTrackableScaffoldRow`) whose cell
 *   skeleton (`rowShape`) differs from every unpaired row of the other
 *   story's table (trivially so when there is none). The comparison either
 *   leaves it unpaired, a whole-row insertion or deletion, or pairs it with a
 *   row of another skeleton, which the row-replacement pass publishes as the
 *   original row deleted then the revised row inserted. Either way the row
 *   goes whole, a cell-level content control with it, and no kept cell gains
 *   or loses content the scaffold holds (#1483); or
 * - it is a trackable scaffold row holding fields
 *   (`holdsOnlyFieldScaffold`), and every unpaired row of the other story's
 *   table holds only plain paragraphs.
 *
 * Two unpaired scaffold rows of one skeleton facing each other stay, as a
 * paired paragraph's field instruction or content-control change does
 * (SDX-CMP-STORY-06): the comparison may pair them as a kept row.
 *
 * A story holding a text box is treated the same way: the box's own content
 * is compared as its own story, and the part's ordinary story is held to the
 * table-topology guard without the unguarded fallback, so a row change the
 * guard refuses leaves the whole part listed (#1469).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @see https://github.com/UseJunior/safe-docx/issues/1467
 * @see https://github.com/UseJunior/safe-docx/issues/1469
 * @see https://github.com/UseJunior/safe-docx/issues/1483
 */
function removeUnpairedTrackableRows(originalRoot: Element, revisedRoot: Element): void {
  const directTables = (root: Element): Element[] =>
    directChildElements(root).filter((child) => isWordElement(child, 'tbl'));
  const rows = (table: Element): Element[] =>
    directChildElements(table).filter((child) => isWordElement(child, 'tr'));
  const originalTables = directTables(originalRoot);
  const revisedTables = directTables(revisedRoot);
  for (let index = 0; index < Math.min(originalTables.length, revisedTables.length); index += 1) {
    const originalRows = rows(originalTables[index]!);
    const revisedRows = rows(revisedTables[index]!);
    const originalKeys = originalRows.map((row) => canonicalNode(row));
    const revisedKeys = revisedRows.map((row) => canonicalNode(row));
    const lengths = Array.from(
      { length: originalRows.length + 1 },
      () => new Array<number>(revisedRows.length + 1).fill(0),
    );
    for (let i = originalRows.length - 1; i >= 0; i -= 1) {
      for (let j = revisedRows.length - 1; j >= 0; j -= 1) {
        lengths[i]![j] = originalKeys[i] === revisedKeys[j]
          ? lengths[i + 1]![j + 1]! + 1
          : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
      }
    }
    const unpairedOriginal = new Set(originalRows);
    const unpairedRevised = new Set(revisedRows);
    for (let i = 0, j = 0; i < originalRows.length && j < revisedRows.length;) {
      if (originalKeys[i] === revisedKeys[j]) {
        unpairedOriginal.delete(originalRows[i]!);
        unpairedRevised.delete(revisedRows[j]!);
        i += 1;
        j += 1;
      } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) i += 1;
      else j += 1;
    }
    for (const [unpaired, otherUnpaired] of [
      [unpairedOriginal, unpairedRevised],
      [unpairedRevised, unpairedOriginal],
    ] as const) {
      const otherOnlyPlain = [...otherUnpaired].every((row) => isPlainTrackableRow(row));
      const otherShapes = new Set([...otherUnpaired].map((row) => rowShape(row)));
      for (const row of unpaired) {
        const removable = isPlainTrackableRow(row)
          || (isTrackableScaffoldRow(row)
            && (!otherShapes.has(rowShape(row)) || (otherOnlyPlain && holdsOnlyFieldScaffold(row))));
        if (removable) row.parentNode?.removeChild(row);
      }
    }
  }
}

/**
 * Whether two header/footer stories share their eligibility scaffold: the
 * formatting the story comparison tracks is left out of both
 * (`removeTrackableFormatting`), and so are the table rows it tracks as
 * whole-row insertions or deletions (`removeUnpairedTrackableRows`).
 */
function ordinaryStoryScaffoldsMatch(originalXml: string, revisedXml: string): boolean {
  const options = { ignoreTrackableFormatting: true } as const;
  const originalRoot = ordinaryStoryScaffoldRoot(originalXml, options);
  const revisedRoot = ordinaryStoryScaffoldRoot(revisedXml, options);
  removeUnpairedTrackableRows(originalRoot, revisedRoot);
  return canonicalNode(originalRoot) === canonicalNode(revisedRoot);
}

/**
 * Paragraph-mark revision markers: a paragraph whose mark is already inserted,
 * deleted or moved keeps its formatting in the scaffold.
 */
const PARAGRAPH_MARK_REVISION_CHILDREN = REVISION_WRAPPER_ELEMENT_NAME_SET;

/**
 * Remove the formatting that `w:rPrChange` (run properties, and the paragraph
 * mark's run properties) and `w:pPrChange` (paragraph properties) can record.
 * Content-control properties (`w:sdtPr`, `w:sdtEndPr`) and table properties
 * are not touched, so a change to them stays a scaffold change.
 *
 * Formatting that already carries a pending `w:rPrChange` / `w:pPrChange` is
 * removed too: the story comparison layers a new formatting revision onto it
 * as one schema-valid record set (see `layeredFormattingRevision.ts`, #1461).
 * A paragraph whose mark is already inserted, deleted or moved keeps all of
 * its formatting, so a change to it stays a scaffold change and is listed.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 * @see https://github.com/UseJunior/safe-docx/issues/1461
 */
function removeTrackableFormatting(root: Element): void {
  const isW = (element: Element | null, localName: string): boolean =>
    element !== null && element.namespaceURI === OOXML.W_NS && element.localName === localName;
  for (const paragraph of Array.from(root.getElementsByTagNameNS(OOXML.W_NS, 'p'))) {
    const paragraphProperties = directChildElements(paragraph).find((child) => isW(child, 'pPr'));
    const markProperties = paragraphProperties
      ? directChildElements(paragraphProperties).find((child) => isW(child, 'rPr'))
      : undefined;
    const runProperties = Array.from(paragraph.getElementsByTagNameNS(OOXML.W_NS, 'rPr'))
      .filter((properties) => isW(properties.parentElement, 'r'));
    const markRevised = !!markProperties && directChildElements(markProperties).some(
      (child) => child.namespaceURI === OOXML.W_NS && PARAGRAPH_MARK_REVISION_CHILDREN.has(child.localName),
    );
    if (markRevised) continue;
    for (const element of runProperties) element.parentNode?.removeChild(element);
    if (paragraphProperties) {
      // `w:sectPr` is not formatting `w:pPrChange` records (CT_PPrBase).
      for (const child of directChildElements(paragraphProperties)) {
        if (!isW(child, 'sectPr')) paragraphProperties.removeChild(child);
      }
      if (directChildElements(paragraphProperties).length === 0) paragraph.removeChild(paragraphProperties);
    }
  }
}

function removeFormattingWhitespace(root: Element): void {
  const textBearingParents = new Set(['t', 'delText', 'instrText', 'delInstrText']);
  const visit = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (
        child.nodeType === 3
        && !(child.nodeValue ?? '').trim()
        && node.nodeType === 1
        && (node === root || directChildElements(node as Element).length > 0)
        && !(
          (node as Element).namespaceURI === OOXML.W_NS
          && textBearingParents.has((node as Element).localName)
        )
      ) {
        node.removeChild(child);
        continue;
      }
      visit(child);
    }
  };
  visit(root);
}

function ordinaryStoryContentFingerprint(xml: string): string {
  const document = parseXml(xml);
  const root = document.documentElement.cloneNode(true) as Element;
  for (const textBox of Array.from(root.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'))) {
    while (textBox.firstChild) textBox.removeChild(textBox.firstChild);
  }
  removeWordSaveIds(root);
  return canonicalNode(root);
}

function bindingClosureKey(kind: 'header' | 'footer', bindings: readonly SectPrBinding[]): string {
  return [
    kind,
    ...bindings
      .map((binding) => `${binding.sectionOrdinal}:${binding.kind}:${binding.role}`)
      .sort(),
  ].join('|');
}

function selectedHeaderSettingsSignature(settingsXml: string | null): string {
  if (!settingsXml) return '';
  const document = parseXml(settingsXml);
  const setting = document.getElementsByTagNameNS(OOXML.W_NS, 'evenAndOddHeaders').item(0);
  return setting ? canonicalNode(setting) : '';
}

function unsupportedBindingChanges(
  issues: ReturnType<typeof auditSectPr>['issues'],
): TextBoxRevisionChange[] {
  return issues.map((issue, index) => ({
    index,
    partPath: issue.targetPath ?? 'word/document.xml',
    reason: `invalid relationship-selected story binding (${issue.type})`,
  }));
}

/**
 * Resolve only the header/footer stories that are selected by direct section
 * bindings. Physical package filenames are allocation details and are not used
 * as cross-document story identity.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.3
 * @see https://github.com/UseJunior/safe-docx/issues/726
 */
async function selectedAncillaryState(
  archive: DocxArchive,
): Promise<SelectedAncillaryState> {
  const documentXml = await archive.getDocumentXml();
  const settingsXml = await readSettingsXml(archive);
  const settingsSignature = selectedHeaderSettingsSignature(settingsXml);
  const relationshipsXml = await archive.getFile('word/_rels/document.xml.rels');
  const preliminary = auditSectPr(documentXml, relationshipsXml);
  if (!preliminary.ok) {
    // Relationship validation belongs to the package-level ancillary safety
    // boundary. Do not replace its precise, stable diagnostics with the
    // narrower text-box error merely because this preparatory scan runs first.
    return {
      documentXml,
      bindingAuditValid: false,
      sectionCount: 0,
      settingsSignature,
      auditBindings: [],
      stories: [],
    };
  }

  const parts = new Map<string, string>();
  for (const targetPath of new Set(
    preliminary.bindings.map((binding) => binding.targetPath),
  )) {
    const xml = await archive.getFile(targetPath);
    if (xml !== null) parts.set(targetPath, xml);
  }
  const audit = auditSectPr(documentXml, relationshipsXml, parts);
  if (!audit.ok) {
    return {
      documentXml,
      bindingAuditValid: false,
      sectionCount: 0,
      settingsSignature,
      auditBindings: [],
      stories: [],
    };
  }

  const bindingsByTarget = new Map<string, SectPrBinding[]>();
  for (const binding of audit.bindings) {
    const current = bindingsByTarget.get(binding.targetPath);
    if (current) current.push(binding);
    else bindingsByTarget.set(binding.targetPath, [binding]);
  }

  const stories: SelectedAncillaryStory[] = [];
  for (const [targetPath, bindings] of [...bindingsByTarget].sort(
    ([left], [right]) => compareCodeUnits(left, right),
  )) {
    const xml = parts.get(targetPath)!;
    const root = parseXml(xml).documentElement;
    stories.push({
      targetPath,
      kind: bindings[0]!.kind,
      bindings,
      xml,
      relationshipsXml: await archive.getFile(owningRelationshipsPath(targetPath)),
      textBoxes: partTextBoxes(xml),
      canonical: canonicalNode(root),
      contentKey: storyContentKey(root),
      scaffold: partScaffoldFingerprint(xml),
      ordinaryContent: ordinaryStoryContentFingerprint(xml),
      bindingClosure: bindingClosureKey(bindings[0]!.kind, bindings),
    });
  }

  return {
    documentXml,
    bindingAuditValid: true,
    sectionCount: audit.stats.totalSectPrCount,
    settingsSignature,
    auditBindings: audit.bindings,
    stories,
    effectiveBindings: resolveEffectiveStoryBindings({
      documentXml,
      relationshipsXml,
      settingsXml,
      packageParts: parts,
    }),
  };
}

function bucketStories(
  stories: SelectedAncillaryStory[],
  keyOf: (story: SelectedAncillaryStory) => string,
): Map<string, SelectedAncillaryStory[]> {
  const buckets = new Map<string, SelectedAncillaryStory[]>();
  for (const story of stories) {
    const key = keyOf(story);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(story);
    else buckets.set(key, [story]);
  }
  for (const bucket of buckets.values()) {
    bucket.sort((left, right) => compareCodeUnits(left.targetPath, right.targetPath));
  }
  return buckets;
}

/**
 * Header/footer story pairs only the aligned sections show, and every story
 * the unequal section runs show, from `sectionAlignedTextBoxStoryPairs`.
 */
interface SectionAlignedFallback {
  pairs: ReadonlyArray<readonly [SelectedAncillaryStory, SelectedAncillaryStory]>;
  runStories: readonly SelectedAncillaryStory[];
}

function pairSelectedAncillaryStories(
  original: SelectedAncillaryStory[],
  revised: SelectedAncillaryStory[],
  pairByBindingClosure: boolean,
  sectionAlignedPairs: ReadonlyArray<readonly [SelectedAncillaryStory, SelectedAncillaryStory]> = [],
  sectionAlignedFallback: SectionAlignedFallback = { pairs: [], runStories: [] },
): {
  pairs: PairedAncillaryStory[];
  unpairedOriginal: SelectedAncillaryStory[];
  unpairedRevised: SelectedAncillaryStory[];
  /** Whether fallback pairs were taken: the result must then hold every page exactly. */
  sectionAlignedFallbackApplied: boolean;
} {
  const originalCandidates = original;
  const revisedCandidates = revised;
  const matchedOriginal = new Set<SelectedAncillaryStory>();
  const matchedRevised = new Set<SelectedAncillaryStory>();
  const pairs: PairedAncillaryStory[] = [];

  const pair = (
    left: SelectedAncillaryStory,
    right: SelectedAncillaryStory,
    bindingClosureMatched: boolean,
    sectionAligned = false,
  ): void => {
    matchedOriginal.add(left);
    matchedRevised.add(right);
    pairs.push({
      id: `ancillary-story-${pairs.length}`,
      original: left,
      revised: right,
      bindingClosureMatched,
      sectionAligned,
    });
  };

  if (pairByBindingClosure) {
    const closureOriginal = bucketStories(
      originalCandidates,
      (story) => story.bindingClosure,
    );
    const closureRevised = bucketStories(
      revisedCandidates,
      (story) => story.bindingClosure,
    );
    for (const key of [...closureOriginal.keys()].sort()) {
      const left = closureOriginal.get(key)!;
      const right = closureRevised.get(key) ?? [];
      if (left.length === 1 && right.length === 1) pair(left[0]!, right[0]!, true);
    }
  } else {
    // A changed section topology pairs text-box stories by where they are
    // shown, before content: an unchanged copy elsewhere must not claim the
    // story the aligned pages show (#1487).
    for (const [left, right] of sectionAlignedPairs) {
      if (!matchedOriginal.has(left) && !matchedRevised.has(right)) pair(left, right, false, true);
    }
  }

  const exactOriginal = bucketStories(
    originalCandidates.filter((story) => !matchedOriginal.has(story)),
    (story) => `${story.kind}|${story.canonical}`,
  );
  const exactRevised = bucketStories(
    revisedCandidates.filter((story) => !matchedRevised.has(story)),
    (story) => `${story.kind}|${story.canonical}`,
  );
  for (const key of [...exactOriginal.keys()].sort()) {
    const left = exactOriginal.get(key)!;
    const right = exactRevised.get(key) ?? [];
    const count = Math.min(left.length, right.length);
    for (let index = 0; index < count; index += 1) {
      pair(left[index]!, right[index]!, false);
    }
  }

  const remainingOriginal = originalCandidates.filter(
    (story) => !matchedOriginal.has(story),
  );
  const remainingRevised = revisedCandidates.filter(
    (story) => !matchedRevised.has(story),
  );
  const scaffoldOriginal = bucketStories(
    remainingOriginal,
    (story) => `${story.kind}|${story.scaffold}`,
  );
  const scaffoldRevised = bucketStories(
    remainingRevised,
    (story) => `${story.kind}|${story.scaffold}`,
  );
  for (const key of [...scaffoldOriginal.keys()].sort()) {
    const left = scaffoldOriginal.get(key)!;
    const right = scaffoldRevised.get(key) ?? [];
    if (left.length === 1 && right.length === 1) {
      pair(left[0]!, right[0]!, false);
    }
  }

  // Pairs only the aligned sections show come last, so they never take a
  // story that exact or scaffold matching pairs, and they are taken only
  // when, with them, every story the unequal runs show is paired: a run
  // story left over means the runs were not read correctly, so the
  // comparison keeps its earlier pairs and its refusal (#1502).
  const fallback = sectionAlignedFallback.pairs.filter(
    ([left, right]) => !matchedOriginal.has(left) && !matchedRevised.has(right),
  );
  const fallbackStories = new Set(fallback.flat());
  const sectionAlignedFallbackApplied =
    fallback.length > 0 &&
    sectionAlignedFallback.runStories.every(
      (story) => matchedOriginal.has(story) || matchedRevised.has(story) || fallbackStories.has(story),
    );
  if (sectionAlignedFallbackApplied) {
    for (const [left, right] of fallback) pair(left, right, false, true);
  }

  return {
    sectionAlignedFallbackApplied,
    pairs,
    unpairedOriginal: originalCandidates.filter(
      (story) => !matchedOriginal.has(story),
    ),
    unpairedRevised: revisedCandidates.filter(
      (story) => !matchedRevised.has(story),
    ),
  };
}

/**
 * Section ordinals of the two documents that show the same pages once the
 * section count or layout changed. The body-level `w:sectPr` is the last
 * section on both sides, and a paragraph-level break the body comparison
 * adds or removes is recorded on paragraph marks (#1144), so the last
 * sections correspond, unless what they show places one of them elsewhere:
 * when a final section is removed or added outright, the section that shows
 * what the other side's last section shows is its counterpart. The other
 * sections align by what they show (`signatures`). Between two aligned
 * sections, a run of unmatched sections of equal length on both sides aligns
 * in order. Runs of unequal length on both sides are returned apart
 * (`unequalRuns`): which of their sections show the same pages is unknown,
 * so every section of one run is taken to show the pages of every section of
 * the other.
 */
function alignedSectionOrdinals(
  original: readonly string[],
  revised: readonly string[],
): {
  aligned: Array<[original: number, revised: number]>;
  unequalRuns: Array<{ original: number[]; revised: number[] }>;
} {
  const unequalRuns: Array<{ original: number[]; revised: number[] }> = [];
  if (original.length === 0 || revised.length === 0) return { aligned: [], unequalRuns };
  const matchedPairs = (left: readonly string[], right: readonly string[]): Array<[number, number]> => {
    const unmatched = unmatchedSequenceOrdinals([...left], [...right]);
    const matchedLeft = left.map((_, index) => index).filter((index) => !unmatched.original.has(index));
    const matchedRight = right.map((_, index) => index).filter((index) => !unmatched.revised.has(index));
    return matchedLeft.map((index, offset): [number, number] => [index, matchedRight[offset]!]);
  };
  const last: [number, number] = [original.length - 1, revised.length - 1];
  const whole = matchedPairs(original, revised);
  const finalSectionMoved = whole.some(([left, right]) => (left === last[0]) !== (right === last[1]));
  const anchors: Array<[number, number]> = finalSectionMoved
    ? whole
    : [...matchedPairs(original.slice(0, -1), revised.slice(0, -1)), last];
  const aligned: Array<[number, number]> = [];
  let previous: [number, number] = [-1, -1];
  for (const anchor of [...anchors, [original.length, revised.length] as [number, number]]) {
    const gap = { original: anchor[0] - previous[0] - 1, revised: anchor[1] - previous[1] - 1 };
    if (gap.original > 0 && gap.original === gap.revised) {
      for (let offset = 1; offset <= gap.original; offset += 1) {
        aligned.push([previous[0] + offset, previous[1] + offset]);
      }
    } else if (gap.original > 0 && gap.revised > 0) {
      unequalRuns.push({
        original: Array.from({ length: gap.original }, (_, offset) => previous[0] + offset + 1),
        revised: Array.from({ length: gap.revised }, (_, offset) => previous[1] + offset + 1),
      });
    }
    if (anchor[0] < original.length) aligned.push(anchor);
    previous = anchor;
  }
  return { aligned, unequalRuns };
}

/**
 * Header/footer stories, at least one of each pair holding a text box, that
 * a changed section topology shows on the same pages.
 *
 * Section ordinals stop naming the same pages once a section is added or
 * removed, so the binding closures of `pairSelectedAncillaryStories` cannot
 * pair such a story. Reject All of the compared document has the original's
 * sections and Accept All the revised document's, and a section's references
 * are the revised ones in both (a `w:sectPrChange` snapshot cannot carry
 * them), so an original story `A` and a revised part `B` correspond when
 * every displayed slot of an aligned section that shows `A` in the original
 * shows `B` in the revised document, and every one that shows `B` showed `A`.
 * A shared part is one story however many sections show it. Every section of
 * a run of unequal length counts as showing the same pages as every section
 * of the other side's run. Where that leaves a story beside more than one
 * story on the other side, the aligned sections alone can still pair it as a
 * fallback (`fallbackPairs`). `pairSelectedAncillaryStories` takes a fallback
 * pair only after exact and scaffold matching leave both stories unpaired,
 * only when neither has an unchanged copy on the other side, and only when
 * the fallback pairs leave no story the runs show unpaired (#1502). A
 * story shown
 * only by a section with no counterpart is not paired here, so a removed or
 * inserted section's own story stays with the lifecycle checks of
 * `sectionBoundLifecycleStories`. The assembled package is still
 * held page by page to both inputs (`assertAncillaryTextBoxStoryProjection`).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.6.18
 * @see https://github.com/UseJunior/safe-docx/issues/1487
 */
function sectionAlignedTextBoxStoryPairs(
  originalState: SelectedAncillaryState,
  revisedState: SelectedAncillaryState,
  blankSlotParts: BlankSlotParts = NO_BLANK_SLOT_PARTS,
): {
  pairs: Array<[SelectedAncillaryStory, SelectedAncillaryStory]>;
  fallback: SectionAlignedFallback;
} {
  const originalBindings = originalState.effectiveBindings;
  const revisedBindings = revisedState.effectiveBindings;
  if (!originalBindings?.ok || !revisedBindings?.ok) return { pairs: [], fallback: { pairs: [], runStories: [] } };
  const slotKey = (
    bindings: EffectiveStoryBindings,
    sectionOrdinal: number,
    kind: SelectedAncillaryStory['kind'],
    role: SectPrBinding['role'],
  ): string | undefined => {
    const slot = effectiveStorySlot(bindings, { sectionOrdinal, kind, role });
    if (!slot?.displayed) return undefined;
    return slot.targetPath ?? `${BLANK_STORY_IDENTITY}:${kind}`;
  };
  const signatures = (
    state: SelectedAncillaryState,
    bindings: EffectiveStoryBindings,
  ): string[] => {
    const canonical = new Map(state.stories.map((story) => [story.targetPath, story.canonical]));
    return Array.from({ length: bindings.sectionCount }, (_, sectionOrdinal) =>
      STORY_KINDS.flatMap((kind) => STORY_ROLES.map((role) => {
        const key = slotKey(bindings, sectionOrdinal, kind, role);
        return `${kind}:${role}:${key === undefined ? '' : canonical.get(key) ?? key}`;
      })).join('\n'));
  };
  const shown = { forward: new Map<string, Set<string>>(), backward: new Map<string, Set<string>>() };
  const note = (map: Map<string, Set<string>>, from: string, to: string): void => {
    const targets = map.get(from) ?? new Set<string>();
    targets.add(to);
    map.set(from, targets);
  };
  const { aligned, unequalRuns } = alignedSectionOrdinals(
    signatures(originalState, originalBindings),
    signatures(revisedState, revisedBindings),
  );
  // `shown` holds what the aligned sections show; `spanned` adds every slot
  // pairing inside the runs of unequal length, whose sections cannot be
  // told apart.
  const spanned = { forward: new Map<string, Set<string>>(), backward: new Map<string, Set<string>>() };
  const noteSlots = (
    maps: Array<{ forward: Map<string, Set<string>>; backward: Map<string, Set<string>> }>,
    originalOrdinal: number,
    revisedOrdinal: number,
  ): void => {
    for (const kind of STORY_KINDS) {
      for (const role of STORY_ROLES) {
        const left = slotKey(originalBindings, originalOrdinal, kind, role);
        const right = slotKey(revisedBindings, revisedOrdinal, kind, role);
        if (left === undefined || right === undefined) continue;
        for (const map of maps) {
          note(map.forward, left, right);
          note(map.backward, right, left);
        }
      }
    }
  };
  for (const [originalOrdinal, revisedOrdinal] of aligned) noteSlots([shown, spanned], originalOrdinal, revisedOrdinal);
  for (const run of unequalRuns) {
    for (const originalOrdinal of run.original) {
      for (const revisedOrdinal of run.revised) noteSlots([spanned], originalOrdinal, revisedOrdinal);
    }
  }
  const originalStories = new Map(originalState.stories.map((story) => [story.targetPath, story]));
  const revisedStories = new Map(revisedState.stories.map((story) => [story.targetPath, story]));
  const runStories = new Set<SelectedAncillaryStory>();
  const noteRunStories = (
    bindings: EffectiveStoryBindings,
    stories: ReadonlyMap<string, SelectedAncillaryStory>,
    ordinals: readonly number[],
  ): void => {
    for (const sectionOrdinal of ordinals) {
      for (const kind of STORY_KINDS) {
        for (const role of STORY_ROLES) {
          const key = slotKey(bindings, sectionOrdinal, kind, role);
          const story = key === undefined ? undefined : stories.get(key);
          if (story) runStories.add(story);
        }
      }
    }
  };
  for (const run of unequalRuns) {
    noteRunStories(originalBindings, originalStories, run.original);
    noteRunStories(revisedBindings, revisedStories, run.revised);
  }
  type StoryPair = [SelectedAncillaryStory, SelectedAncillaryStory];
  const pairThrough = (
    map: { forward: Map<string, Set<string>>; backward: Map<string, Set<string>> },
    taken: ReadonlySet<SelectedAncillaryStory>,
    admits: (left: SelectedAncillaryStory, right: SelectedAncillaryStory) => boolean,
  ): StoryPair[] => {
    const found: StoryPair[] = [];
    for (const left of originalState.stories) {
      if (taken.has(left)) continue;
      const targets = map.forward.get(left.targetPath);
      if (targets?.size !== 1) continue;
      const right = revisedStories.get([...targets][0]!);
      if (!right || right.kind !== left.kind || taken.has(right)) continue;
      // A plain story pairs here only with a blank slot story
      // `normalizeExplicitStorySlots` added across a changed section count:
      // the pair is the story's whole insertion or deletion
      // (`slotLifecycleStoryInput`, #1475). Other plain stories are left to
      // `sectionAlignedOrdinaryStoryInputs`.
      // A story already holding tracked changes is left out: lifecycle
      // marking would restamp their author and date.
      const slotLifecycle = blankSlotParts.original.has(left.targetPath) !== blankSlotParts.revised.has(right.targetPath) &&
        !holdsTrackedRevision(left.xml) && !holdsTrackedRevision(right.xml);
      if (left.textBoxes.length === 0 && right.textBoxes.length === 0 && !slotLifecycle) continue;
      if (!admits(left, right)) continue;
      const sources = map.backward.get(right.targetPath);
      if (sources?.size === 1 && sources.has(left.targetPath)) found.push([left, right]);
    }
    return found;
  };
  // A story pairs when the aligned sections and the runs, taken together,
  // show it with one story on the other side, both ways.
  const pairs = pairThrough(spanned, new Set(), () => true);
  // A run that shows a story beside another can still leave the aligned
  // sections showing it with one story only (#1502). Such a pair is a
  // fallback: it is taken only after exact and scaffold matching leave both
  // stories unpaired, and only when neither has an unchanged copy on the
  // other side.
  const exactKey = (story: SelectedAncillaryStory): string => `${story.kind}|${story.canonical}`;
  const originalExact = new Set(originalState.stories.map(exactKey));
  const revisedExact = new Set(revisedState.stories.map(exactKey));
  const fallbackPairs = pairThrough(
    shown,
    new Set(pairs.flat()),
    (left, right) => !revisedExact.has(exactKey(left)) && !originalExact.has(exactKey(right)),
  );
  return { pairs, fallback: { pairs: fallbackPairs, runStories: [...runStories] } };
}

function hasAncestorLocalName(element: Element, name: string): boolean {
  for (let parent = element.parentNode; parent; parent = parent.parentNode) {
    if (
      parent.nodeType === 1 &&
      ((parent as Element).localName ||
        (parent as Element).tagName.replace(/^.*:/u, '')) === name
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Drop the white space between a section's property elements. `w:sectPr` has
 * element-only content, so that white space is formatting, not a property,
 * and a reference added or removed by an editor must not change it (#1394).
 */
function withoutFormattingWhitespace(section: Element): Element {
  const walk = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3 && /^\s*$/u.test(child.nodeValue ?? '')) node.removeChild(child);
      else if (child.nodeType === 1) walk(child);
    }
  };
  walk(section);
  return section;
}

function sectionPropertyFingerprints(documentXml: string): string[] {
  const document = parseXml(documentXml);
  return Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'sectPr'))
    .filter((section) => !hasAncestorLocalName(section, 'sectPrChange'))
    .map((section) => {
      const clone = withoutFormattingWhitespace(section.cloneNode(true) as Element);
      for (const child of directChildElements(clone)) {
        if (
          child.namespaceURI === OOXML.W_NS &&
          (child.localName === 'headerReference' ||
            child.localName === 'footerReference' ||
            child.localName === 'sectPrChange')
        ) {
          clone.removeChild(child);
        }
      }
      return canonicalNode(clone);
    });
}

function ordinarySectionTopologyFingerprints(documentXml: string): string[] {
  const document = parseXml(documentXml);
  return Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'sectPr'))
    .filter((section) => !hasAncestorLocalName(section, 'sectPrChange'))
    .map((section) => {
      const clone = withoutFormattingWhitespace(section.cloneNode(true) as Element);
      const references = [
        ...Array.from(clone.getElementsByTagNameNS(OOXML.W_NS, 'headerReference')),
        ...Array.from(clone.getElementsByTagNameNS(OOXML.W_NS, 'footerReference')),
      ];
      for (const reference of references) {
        reference.setAttributeNS(RELATIONSHIPS_NS, 'r:id', '__selected_story__');
      }
      // The references are one unordered choice group in CT_SectPr, so their
      // order is not part of the topology (#1394).
      const anchor = references.length > 0 ? references[0]! : undefined;
      if (anchor) {
        const placeholder = clone.ownerDocument!.createComment('references');
        clone.insertBefore(placeholder, directChildElements(clone).find((child) => references.includes(child)) ?? anchor);
        for (const reference of references) reference.parentNode?.removeChild(reference);
        const key = (reference: Element): string =>
          `${reference.localName}:${reference.getAttributeNS(OOXML.W_NS, 'type') ?? reference.getAttribute('w:type') ?? ''}`;
        for (const reference of references.sort((left, right) => compareCodeUnits(key(left), key(right)))) {
          clone.insertBefore(reference, placeholder);
        }
        clone.removeChild(placeholder);
      }
      return canonicalNode(clone);
    });
}

function bindingSlotSet(state: SelectedAncillaryState): string[] {
  return state.auditBindings
    .map((binding) => `${binding.sectionOrdinal}:${binding.kind}:${binding.role}`)
    .sort();
}

function ordinaryStoryTopologyMatches(
  original: SelectedAncillaryState,
  revised: SelectedAncillaryState,
): boolean {
  return original.sectionCount === revised.sectionCount
    && original.settingsSignature === revised.settingsSignature
    && JSON.stringify(bindingSlotSet(original)) === JSON.stringify(bindingSlotSet(revised))
    && JSON.stringify(ordinarySectionTopologyFingerprints(original.documentXml))
      === JSON.stringify(ordinarySectionTopologyFingerprints(revised.documentXml));
}

function sectionSignatures(
  state: SelectedAncillaryState,
  side: 'original' | 'revised',
  pairIdByPath: ReadonlyMap<string, string>,
): string[] {
  const properties = sectionPropertyFingerprints(state.documentXml);
  return properties.map((property, sectionOrdinal) => {
    const bindings = state.auditBindings
      .filter((binding) => binding.sectionOrdinal === sectionOrdinal)
      .sort((left, right) =>
        compareCodeUnits(`${left.kind}:${left.role}`, `${right.kind}:${right.role}`),
      );
    const slots = bindings.map((binding) => {
      const selected = state.stories.find(
        (story) => story.targetPath === binding.targetPath,
      );
      // A paired story carries its pair id on both sides; an unpaired one
      // never matches across sides. This holds for plain stories too, so a
      // removed middle section whose footer is unpaired is not matched to the
      // surviving section that shifted into its position (#754).
      const identity = selected
        ? pairIdByPath.get(binding.targetPath) ??
          `${side}:unpaired:${binding.targetPath}`
        : `plain:${binding.kind}:${binding.role}`;
      return `${binding.kind}:${binding.role}:${identity}`;
    });
    return `${property}\n${slots.join('\n')}`;
  });
}

function unmatchedSequenceOrdinals(
  original: string[],
  revised: string[],
): { original: Set<number>; revised: Set<number> } {
  const lengths = Array.from(
    { length: original.length + 1 },
    () => Array<number>(revised.length + 1).fill(0),
  );
  for (let left = original.length - 1; left >= 0; left -= 1) {
    for (let right = revised.length - 1; right >= 0; right -= 1) {
      lengths[left]![right] = original[left] === revised[right]
        ? 1 + lengths[left + 1]![right + 1]!
        : Math.max(lengths[left + 1]![right]!, lengths[left]![right + 1]!);
    }
  }
  const matchedOriginal = new Set<number>();
  const matchedRevised = new Set<number>();
  let left = 0;
  let right = 0;
  while (left < original.length && right < revised.length) {
    if (original[left] === revised[right]) {
      matchedOriginal.add(left);
      matchedRevised.add(right);
      left += 1;
      right += 1;
    } else if (lengths[left + 1]![right]! >= lengths[left]![right + 1]!) {
      left += 1;
    } else {
      right += 1;
    }
  }
  return {
    original: new Set(
      original.map((_, index) => index).filter((index) => !matchedOriginal.has(index)),
    ),
    revised: new Set(
      revised.map((_, index) => index).filter((index) => !matchedRevised.has(index)),
    ),
  };
}

/**
 * Classify unpaired selected stories by section lifecycle.
 *
 * `inserted` stories exist only on the revised side and are selected
 * exclusively by inserted sections. `deleted` stories exist only on the
 * original side and are selected exclusively by section slots with no
 * revised-side counterpart: the section was removed, or it survived but no
 * longer selects that header/footer role. A slot counts as removed only when
 * no unmatched revised section selects the same header/footer role; when one
 * does, the revision may have rebound the slot to a different part rather
 * than removed it, and the pair stays unrepresented rather than being shown
 * as a deletion with no matching insertion. Both lifecycles are represented
 * by tracking every paragraph of the story. The pipeline still confirms,
 * against the outer comparison, that reject-all reselects a deleted story
 * and accept-all does not (`deletedAncillaryStoryOutputPaths`).
 *
 * Unpaired text-box stories outside those lifecycles are unsupported. On the
 * original side the guard also admits the older, wider rule (the section
 * count fell and the story's sections are unmatched) so that inputs which
 * compared before #754 keep comparing; those stories are left unrepresented.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @see https://github.com/UseJunior/safe-docx/issues/648
 * @see https://github.com/UseJunior/safe-docx/issues/754
 */
function sectionBoundLifecycleStories(
  originalState: SelectedAncillaryState,
  revisedState: SelectedAncillaryState,
  pairs: PairedAncillaryStory[],
  unpairedOriginal: SelectedAncillaryStory[],
  unpairedRevised: SelectedAncillaryStory[],
): { inserted: SelectedAncillaryStory[]; deleted: SelectedAncillaryStory[]; unsupported: TextBoxRevisionChange[] } {
  if (unpairedOriginal.length === 0 && unpairedRevised.length === 0) {
    return { inserted: [], deleted: [], unsupported: [] };
  }
  const originalPairIds = new Map(
    pairs.map((pair) => [pair.original.targetPath, pair.id]),
  );
  const revisedPairIds = new Map(
    pairs.map((pair) => [pair.revised.targetPath, pair.id]),
  );
  const unmatched = unmatchedSequenceOrdinals(
    sectionSignatures(originalState, 'original', originalPairIds),
    sectionSignatures(revisedState, 'revised', revisedPairIds),
  );
  const changes: TextBoxRevisionChange[] = [];
  const isInsertedLifecycle = (story: SelectedAncillaryStory): boolean =>
    revisedState.sectionCount > originalState.sectionCount &&
    story.bindings.every((binding) =>
      unmatched.revised.has(binding.sectionOrdinal),
    );
  const reboundRoles = new Set(
    revisedState.auditBindings
      .filter((binding) => unmatched.revised.has(binding.sectionOrdinal))
      .map((binding) => `${binding.kind}:${binding.role}`),
  );
  const isDeletedLifecycle = (story: SelectedAncillaryStory): boolean =>
    story.bindings.every((binding) =>
      unmatched.original.has(binding.sectionOrdinal) &&
      !reboundRoles.has(`${binding.kind}:${binding.role}`),
    );
  const isRemovedSectionStory = (story: SelectedAncillaryStory): boolean =>
    originalState.sectionCount > revisedState.sectionCount &&
    story.bindings.every((binding) =>
      unmatched.original.has(binding.sectionOrdinal),
    );

  for (const story of unpairedOriginal.filter(
    (candidate) => candidate.textBoxes.length > 0,
  )) {
    if (!isDeletedLifecycle(story) && !isRemovedSectionStory(story)) {
      changes.push({
        index: 0,
        partPath: story.targetPath,
        reason:
          'unpaired ancillary text-box story is not owned exclusively by a removed section slot',
      });
    }
  }
  for (const story of unpairedRevised.filter(
    (candidate) => candidate.textBoxes.length > 0,
  )) {
    if (!isInsertedLifecycle(story)) {
      changes.push({
        index: 0,
        partPath: story.targetPath,
        reason:
          'unpaired ancillary text-box story is not owned exclusively by an inserted section',
      });
    }
  }
  return {
    inserted: unpairedRevised.filter(isInsertedLifecycle),
    deleted: unpairedOriginal.filter(isDeletedLifecycle),
    unsupported: changes,
  };
}

/**
 * `paired` with each unpaired story that is the other document's story saved
 * again: the same but for Word's save ids, and the only one like it in either
 * document. Copies of one footer inside a document often differ in nothing
 * but those ids, so the other keys keep them, and this runs only where the
 * comparison would be refused without it. The pairs are taken only when, with
 * them, every story holding a text box is paired: one left over may be the
 * edited original beside a copy of it, whose edit would then go untracked.
 */
function withStoriesSavedAgain(
  paired: ReturnType<typeof pairSelectedAncillaryStories>,
  original: readonly SelectedAncillaryStory[],
  revised: readonly SelectedAncillaryStory[],
): ReturnType<typeof pairSelectedAncillaryStories> {
  const alike = (stories: readonly SelectedAncillaryStory[], story: SelectedAncillaryStory): SelectedAncillaryStory[] =>
    stories.filter((candidate) => candidate.kind === story.kind && candidate.contentKey === story.contentKey);
  const pairs = [...paired.pairs];
  for (const story of paired.unpairedOriginal) {
    const [counterpart] = alike(paired.unpairedRevised, story);
    if (!counterpart || alike(original, story).length !== 1 || alike(revised, story).length !== 1) continue;
    pairs.push({
      id: `ancillary-story-${pairs.length}`,
      original: story,
      revised: counterpart,
      bindingClosureMatched: false,
      sectionAligned: false,
    });
  }
  const matched = new Set(pairs.flatMap((pair) => [pair.original, pair.revised]));
  const unpairedOriginal = paired.unpairedOriginal.filter((story) => !matched.has(story));
  const unpairedRevised = paired.unpairedRevised.filter((story) => !matched.has(story));
  if ([...unpairedOriginal, ...unpairedRevised].some((story) => story.textBoxes.length > 0)) return paired;
  return { ...paired, pairs, unpairedOriginal, unpairedRevised };
}

/**
 * Align every header/footer box the two parts store differently, in the
 * original part. Header and footer boxes pair by visual position; a box that
 * gained or lost a spelling (VML only, DrawingML only, or twinned in
 * `mc:AlternateContent`) and keeps the identity of the spelling both sides
 * store takes the revised storage around its original story, so its text is
 * compared in every stored copy. A header or footer story is spliced into the
 * revised part, so the revised storage is carried whether or not its text
 * changed; a changed shared spelling, or a spelling only one side stores, is
 * reported for the `drawing` scope, as any header/footer drawing change is
 * (#1382). A box that names another identity, or whose storage cannot be
 * carried, is refused: a header or footer cannot track a replaced box (#1384).
 *
 * @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
 * @conformance ECMA-376 edition 5, Part 1 § 20.4.2.38
 * @see https://github.com/UseJunior/safe-docx/issues/1383
 */
function alignAncillaryTextBoxStorage(
  originalXml: string,
  revisedXml: string,
  originalTargets: ReadonlyMap<string, string>,
  revisedTargets: ReadonlyMap<string, string>,
  partPath: string,
): { xml: string; boxes: Array<{ visualIndex: number; visible: boolean; element: UnrepresentedDrawingChange['element']; name?: string }> } {
  const originalDocument = parseXml(originalXml);
  const revisedDocument = parseXml(revisedXml);
  const originalGroups = textBoxGroups(originalDocument);
  const revisedGroups = textBoxGroups(revisedDocument);
  if (originalGroups.length !== revisedGroups.length) return { xml: originalXml, boxes: [] };
  const rawIndexOf = (document: Document): Map<Element, number> =>
    new Map(Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'))
      .map((copy, rawIndex) => [copy, rawIndex]));
  const originalCandidates = textBoxPairingCandidates(originalGroups, rawIndexOf(originalDocument));
  const revisedCandidates = textBoxPairingCandidates(revisedGroups, rawIndexOf(revisedDocument));
  const boxes: Array<{ visualIndex: number; visible: boolean; element: UnrepresentedDrawingChange['element']; name?: string }> = [];
  for (const [visualIndex, revised] of revisedCandidates.entries()) {
    const original = originalCandidates[visualIndex]!;
    if (original.storage === revised.storage) continue;
    const refuse = (reason: string): never => {
      throw new UnsupportedTextBoxRevisionError([{
        index: visualIndex,
        partPath,
        reason,
        originalParagraphId: textBoxParagraphId(original.copies[0]!),
        revisedParagraphId: textBoxParagraphId(revised.copies[0]!),
      }]);
    };
    const [smaller, larger] = (original.tokens ?? []).length <= (revised.tokens ?? []).length
      ? [original.tokens ?? [], revised.tokens ?? []]
      : [revised.tokens ?? [], original.tokens ?? []];
    if (smaller.length === 0 || !smaller.every((token) => larger.includes(token))) {
      refuse('the ancillary text-box scaffold names a different drawing (its anchor identity changed)');
    }
    const rendered = revisedGroups[visualIndex]!.selected;
    const alignment = textBoxStorageAlignment(
      original.copies,
      revised.copies,
      rendered,
      originalTargets,
      revisedTargets,
    );
    if (!alignment) {
      refuse(DIVERGENT_STORAGE_SHAPE_REASON);
      continue;
    }
    alignment.apply();
    boxes.push({
      visualIndex,
      visible: alignment.visible,
      element: alignment.renderedContainer.localName as UnrepresentedDrawingChange['element'],
      ...(alignment.name !== undefined ? { name: alignment.name } : {}),
    });
  }
  return boxes.length > 0
    ? { xml: serializer.serializeToString(originalDocument), boxes }
    : { xml: originalXml, boxes };
}

/** The run that anchors a text box: the nearest `w:r` above its story. */
function anchorRun(textBox: Element): Element | undefined {
  for (let node = textBox.parentNode; node?.nodeType === 1; node = node.parentNode) {
    const element = node as Element;
    if (element.namespaceURI === OOXML.W_NS && element.localName === 'r') return element;
  }
  return undefined;
}

/** The anchor run with every story emptied: the drawing and its run properties. */
function anchorRunFingerprint(textBox: Element): string | undefined {
  const run = anchorRun(textBox);
  if (!run) return undefined;
  const clone = run.cloneNode(true) as Element;
  for (const story of Array.from(clone.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'))) {
    while (story.firstChild) story.removeChild(story.firstChild);
  }
  return canonicalNode(clone);
}

function isInsideAny(element: Element, containers: ReadonlySet<Element>): boolean {
  for (let node = element.parentNode; node?.nodeType === 1; node = node.parentNode) {
    if (containers.has(node as Element)) return true;
  }
  return false;
}

/**
 * The comparison inputs of a header or footer part that gains or loses a text
 * box, or `undefined` when its boxes pair one for one in order (the
 * positional path in `ancillaryStoryInputs` handles those).
 *
 * Boxes pair by anchor identity, as in the body (#1031). A box with no
 * counterpart, one stored differently with no identifier in common (#1383),
 * or one whose drawing changed under the same identity, stays whole in a
 * comparison of the entire part, which tracks its anchor run as inserted or
 * deleted; `markTrackedTextBoxLifecycles` then marks every paragraph of its
 * story the same way. A paired box whose text changed is compared as its own
 * story and found again in the compared part by its placeholder token, since
 * the compared part holds the deleted and the inserted boxes together and
 * raw positions match neither input. Everything else in the part must share
 * the admitted scaffold and relationship closure, as for a topology-matched
 * ordinary story.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.3
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @see https://github.com/UseJunior/safe-docx/issues/1384
 */
async function lifecycleAncillaryStoryInputs(
  pair: PairedAncillaryStory,
  topologyMatches: boolean,
  originalArchive: DocxArchive,
  revisedArchive: DocxArchive,
  originalDocumentXml: string,
  revisedDocumentXml: string,
): Promise<TextBoxStoryInput[] | undefined> {
  const originalDocument = parseXml(pair.original.xml);
  const revisedDocument = parseXml(pair.revised.xml);
  const originalCopies = Array.from(originalDocument.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'));
  const revisedCopies = Array.from(revisedDocument.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'));
  const originalRawIndex = new Map(originalCopies.map((copy, rawIndex) => [copy, rawIndex]));
  const revisedRawIndex = new Map(revisedCopies.map((copy, rawIndex) => [copy, rawIndex]));
  const originalCandidates = textBoxPairingCandidates(textBoxGroups(originalDocument), originalRawIndex);
  const revisedCandidates = textBoxPairingCandidates(textBoxGroups(revisedDocument), revisedRawIndex);
  const pairing = pairTextBoxCandidates(originalCandidates, revisedCandidates);
  if (
    originalCandidates.length === revisedCandidates.length &&
    pairing.pairs.length === revisedCandidates.length &&
    pairing.pairs.every(([originalIndex, revisedIndex]) => originalIndex === revisedIndex)
  ) {
    return undefined;
  }
  const partPath = pair.revised.targetPath;
  const originalOrdinals = visualTextBoxOrdinals(originalDocument);
  const originalLocations = originalBoxLocations(originalDocument);
  const revisedOrdinals = visualTextBoxOrdinals(revisedDocument);
  const refuse = (
    side: 'original' | 'revised',
    copy: Element | undefined,
    reason: string,
  ): never => {
    const rawIndex = copy
      ? (side === 'original' ? originalRawIndex : revisedRawIndex).get(copy) ?? 0
      : 0;
    throw new UnsupportedTextBoxRevisionError([{
      index: (side === 'original' ? originalOrdinals : revisedOrdinals)[rawIndex] ?? rawIndex,
      partPath,
      reason,
      ...(copy
        ? side === 'original'
          ? { originalParagraphId: textBoxParagraphId(copy) }
          : { revisedParagraphId: textBoxParagraphId(copy) }
        : {}),
    }]);
  };
  if (pairing.ambiguousStorage) {
    refuse(
      'revised',
      revisedCandidates[pairing.ambiguousStorage.revised]?.copies[0],
      DIVERGENT_STORAGE_SHAPE_REASON,
    );
  }
  const pairedOriginal = new Set(pairing.pairs.map(([originalIndex]) => originalIndex));
  const firstUnpaired = revisedCandidates.find((_, index) =>
    !pairing.pairs.some(([, revisedIndex]) => revisedIndex === index));
  if (!storiesShareSlots(pair, topologyMatches)) {
    refuse(
      firstUnpaired ? 'revised' : 'original',
      firstUnpaired?.copies[0] ??
        originalCandidates.find((_, index) => !pairedOriginal.has(index))?.copies[0],
      'inserted or deleted ancillary text-box topology is not supported',
    );
  }

  // A pair whose storage or drawing differs is replaced whole, as is every
  // box inside a replaced box's story.
  const kept: Array<[original: Element[], revised: Element[]]> = [];
  for (const [originalIndex, revisedIndex] of pairing.pairs) {
    const original = originalCandidates[originalIndex]!;
    const revised = revisedCandidates[revisedIndex]!;
    if (
      original.storage !== revised.storage ||
      original.copies.some((copy, offset) =>
        anchorRunFingerprint(copy) === undefined ||
        anchorRunFingerprint(copy) !== anchorRunFingerprint(revised.copies[offset]!))
    ) {
      continue;
    }
    kept.push([original.copies, revised.copies]);
  }
  const keptOriginal = new Set(kept.flatMap(([copies]) => copies));
  const keptRevised = new Set(kept.flatMap(([, copies]) => copies));
  const replacedOriginal = new Set(originalCopies.filter((copy) => !keptOriginal.has(copy)));
  const replacedRevised = new Set(revisedCopies.filter((copy) => !keptRevised.has(copy)));
  for (let changed = true; changed;) {
    changed = false;
    for (const [index, [originalGroup, revisedGroup]] of kept.entries()) {
      if (
        originalGroup.some((copy) => isInsideAny(copy, replacedOriginal)) ||
        revisedGroup.some((copy) => isInsideAny(copy, replacedRevised))
      ) {
        for (const copy of originalGroup) replacedOriginal.add(copy);
        for (const copy of revisedGroup) replacedRevised.add(copy);
        kept.splice(index, 1);
        changed = true;
        break;
      }
    }
  }

  const originalTargets = relationshipTargets(pair.original.relationshipsXml);
  const revisedTargets = relationshipTargets(pair.revised.relationshipsXml);
  for (const [side, replaced, targets] of [
    ['original', replacedOriginal, originalTargets],
    ['revised', replacedRevised, revisedTargets],
  ] as const) {
    for (const copy of replaced) {
      if (isInsideAny(copy, replaced)) continue;
      const verb = side === 'original' ? 'deleted' : 'inserted';
      const reason =
        unsupportedStoryReason(copy, { allowNestedTextBoxes: true }) ??
        (anchorRun(copy) === undefined ? 'its drawing has no anchor run' : undefined) ??
        (relationshipClosureFingerprint(copy, targets) === undefined
          ? 'its relationship closure could not be resolved'
          : undefined);
      if (reason) refuse(side, copy, `${verb} ancillary text box: ${reason}`);
    }
  }

  const stories: TextBoxStoryInput[] = [];
  const placeholders: Array<[original: Element, revised: Element, token: string]> = [];
  const placeholderPrefix = collisionFreePlaceholderPrefix([originalDocument, revisedDocument]);
  for (const [originalGroup, revisedGroup] of kept) {
    for (const [offset, originalCopy] of originalGroup.entries()) {
      const revisedCopy = revisedGroup[offset]!;
      const originalClosure = relationshipClosureFingerprint(originalCopy, originalTargets);
      const revisedClosure = relationshipClosureFingerprint(revisedCopy, revisedTargets);
      if (
        canonicalNode(originalCopy) === canonicalNode(revisedCopy) &&
        originalClosure === revisedClosure
      ) {
        continue;
      }
      const reason =
        unsupportedStoryReason(originalCopy) ??
        unsupportedStoryReason(revisedCopy) ??
        (originalClosure === undefined || revisedClosure === undefined
          ? 'the ancillary text-box relationship closure could not be resolved'
          : undefined) ??
        scaffoldPairingReason(
          originalCopy,
          revisedCopy,
          'the ancillary VML shape scaffold could not be paired',
        );
      if (reason) refuse('revised', revisedCopy, reason);
      const index = revisedRawIndex.get(revisedCopy)!;
      const storyOriginalArchive = await originalArchive.clone();
      const storyRevisedArchive = await revisedArchive.clone();
      storyOriginalArchive.setDocumentXml(storyDocumentXmlFromPart(
        originalDocumentXml,
        pair.original.xml,
        originalRawIndex.get(originalCopy)!,
      ));
      storyRevisedArchive.setDocumentXml(storyDocumentXmlFromPart(
        revisedDocumentXml,
        pair.revised.xml,
        index,
      ));
      storyOriginalArchive.setFile(
        'word/_rels/document.xml.rels',
        promotedStoryRelationshipsXml(pair.original.relationshipsXml, pair.original.targetPath),
      );
      storyRevisedArchive.setFile(
        'word/_rels/document.xml.rels',
        promotedStoryRelationshipsXml(pair.revised.relationshipsXml, partPath),
      );
      const placeholder = placeholderToken(index, placeholderPrefix);
      stories.push({
        index,
        visualIndex: revisedOrdinals[index] ?? index,
        originalVisualIndex: originalLocations[originalRawIndex.get(originalCopy)!],
        originalPartPath: pair.original.targetPath,
        partPath,
        container: 'textBox',
        placeholder,
        original: await storyOriginalArchive.save(),
        revised: await storyRevisedArchive.save(),
      });
      placeholders.push([originalCopy, revisedCopy, placeholder]);
    }
  }
  // Both sides carry the revised raw index, so the part comparison sees one
  // unchanged placeholder and the splice finds it by that token.
  for (const [originalCopy, revisedCopy, placeholder] of placeholders) {
    createPlaceholder(originalCopy, 0, placeholder);
    createPlaceholder(revisedCopy, 0, placeholder);
  }

  // Outside the replaced boxes, the part must differ only where an ordinary
  // story may: plain paragraph text under the same relationships.
  const withoutReplacedAnchors = (document: Document, replaced: ReadonlySet<Element>): Document => {
    const clone = parseXml(serializer.serializeToString(document));
    const cloneCopies = Array.from(clone.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'));
    const sourceCopies = Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'));
    const runs = new Set<Element>();
    for (const [rawIndex, copy] of sourceCopies.entries()) {
      if (!replaced.has(copy) || isInsideAny(copy, replaced)) continue;
      const run = anchorRun(cloneCopies[rawIndex]!);
      if (run) runs.add(run);
    }
    for (const run of runs) {
      // A wrapper the anchor alone filled (a box already tracked in the
      // source) goes with it, so it does not read as a scaffold change.
      let parent = run.parentNode as Element | null;
      parent?.removeChild(run);
      while (
        parent &&
        parent.namespaceURI === OOXML.W_NS &&
        REVISION_WRAPPER_NAMES.has(parent.localName) &&
        directChildElements(parent).length === 0
      ) {
        const next = parent.parentNode as Element | null;
        next?.removeChild(parent);
        parent = next;
      }
    }
    return clone;
  };
  const originalRest = withoutReplacedAnchors(originalDocument, replacedOriginal);
  const revisedRest = withoutReplacedAnchors(revisedDocument, replacedRevised);
  const originalRestClosure = relationshipClosureFingerprint(originalRest.documentElement, originalTargets);
  const revisedRestClosure = relationshipClosureFingerprint(revisedRest.documentElement, revisedTargets);
  if (
    ordinaryStoryScaffoldFingerprint(serializer.serializeToString(originalRest), trackableFormatting) !==
      ordinaryStoryScaffoldFingerprint(serializer.serializeToString(revisedRest), trackableFormatting) ||
    originalRestClosure === undefined ||
    originalRestClosure !== revisedRestClosure
  ) {
    refuse(
      firstUnpaired ? 'revised' : 'original',
      firstUnpaired?.copies[0] ?? [...replacedOriginal][0],
      'the header/footer around an inserted or deleted text box changed outside its plain paragraph text',
    );
  }

  const storyOriginalArchive = await originalArchive.clone();
  const storyRevisedArchive = await revisedArchive.clone();
  storyOriginalArchive.setDocumentXml(storyDocumentXmlFromPartRoot(
    originalDocumentXml,
    serializer.serializeToString(originalDocument),
  ));
  storyRevisedArchive.setDocumentXml(storyDocumentXmlFromPartRoot(
    revisedDocumentXml,
    serializer.serializeToString(revisedDocument),
  ));
  storyOriginalArchive.setFile(
    'word/_rels/document.xml.rels',
    promotedStoryRelationshipsXml(pair.original.relationshipsXml, pair.original.targetPath),
  );
  storyRevisedArchive.setFile(
    'word/_rels/document.xml.rels',
    promotedStoryRelationshipsXml(pair.revised.relationshipsXml, partPath),
  );
  // The part story goes first: the box stories are spliced into its result.
  return [{
    index: 0,
    visualIndex: 0,
    partPath,
    originalPartPath: pair.original.targetPath,
    container: 'ancillaryPart',
    ancillaryMode: 'ordinary',
    original: await storyOriginalArchive.save(),
    revised: await storyRevisedArchive.save(),
  }, ...stories];
}

/**
 * Blank stories `normalizeExplicitStorySlots` added, by side and part path:
 * a slot the other document selects a story for, which this side showed
 * blank (#1394).
 */
export interface BlankSlotParts {
  original: ReadonlySet<string>;
  revised: ReadonlySet<string>;
}

const NO_BLANK_SLOT_PARTS: BlankSlotParts = { original: new Set(), revised: new Set() };

/**
 * Whether every block-level child of the story part is one lifecycle marking
 * tracks: a paragraph, a table (each row is tracked inserted or deleted,
 * `markLifecycleRow`), or a block content control or custom XML element
 * holding such blocks. Neither container carries a revision marker, but on
 * the side without the story it is left holding only paragraphs and rows
 * marked away, so it shows nothing (`isBlankStoryPart`) and its last
 * paragraph is made to read as the blank story. A data-bound control is
 * refused: Word refreshes its shown text from a custom XML part, so the
 * emptied control would not stay empty.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
 * @see https://github.com/UseJunior/safe-docx/issues/1474
 */
function holdsLifecycleTrackableBlocks(partXml: string): boolean {
  const root = parseXml(partXml).documentElement;
  if (!root) return false;
  if (root.getElementsByTagNameNS(OOXML.W_NS, 'dataBinding').length > 0) return false;
  const trackable = (container: Element): boolean => {
    const blocks = directChildElements(container).filter((element) =>
      !isWordSaveMarker(element) && (element.namespaceURI !== OOXML.W_NS ||
      !['bookmarkStart', 'bookmarkEnd', 'permStart', 'permEnd', 'sdtPr', 'sdtEndPr', 'customXmlPr']
        .includes(element.localName)));
    return blocks.every((element) => {
      if (element.namespaceURI !== OOXML.W_NS) return false;
      if (element.localName === 'p' || element.localName === 'tbl') return true;
      if (element.localName === 'customXml') return trackable(element);
      if (element.localName === 'sdt') {
        const content = directChildElements(element).filter((child) => child.localName === 'sdtContent');
        return content.length === 1 && trackable(content[0]!);
      }
      return false;
    });
  };
  return directChildElements(root).length > 0 && trackable(root);
}

/**
 * A pair whose one side is a blank slot story is a whole insertion or
 * deletion of the other side's story, whatever its scaffold: the slot shows
 * nothing on the blank side (§17.10.5, §17.10.2). An attached story is
 * marked inserted in its own part; a dropped story is marked deleted and
 * written into the blank part the revised side selects in its place. Only a
 * pair selected by the same slots on both sides qualifies.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @see https://github.com/UseJunior/safe-docx/issues/1394
 */
async function slotLifecycleStoryInput(
  pair: PairedAncillaryStory,
  blankSlotParts: BlankSlotParts,
  originalArchive: DocxArchive,
  revisedArchive: DocxArchive,
  originalDocumentXml: string,
  revisedDocumentXml: string,
): Promise<TextBoxStoryInput | undefined> {
  const originalBlank = blankSlotParts.original.has(pair.original.targetPath);
  const revisedBlank = blankSlotParts.revised.has(pair.revised.targetPath);
  if (originalBlank === revisedBlank) return undefined;
  // Section ordinals name the same pages only in a matched topology; a pair
  // of a changed one is shown on the aligned pages instead (#1475).
  if (!pair.sectionAligned && pair.original.bindingClosure !== pair.revised.bindingClosure) return undefined;
  // Lifecycle marking restamps a prior paragraph-mark revision's author and
  // date; a section-aligned story already holding tracked changes keeps the
  // earlier outcome (PRESERVE, #1475).
  if (pair.sectionAligned && (holdsTrackedRevision(pair.original.xml) || holdsTrackedRevision(pair.revised.xml))) {
    return undefined;
  }
  // The story's paragraphs and rows are tracked and its last paragraph is made
  // to read as the blank story. Any other block is left to the ordinary
  // pairing and its checks, which report what they cannot carry.
  if (!holdsLifecycleTrackableBlocks(originalBlank ? pair.revised.xml : pair.original.xml)) return undefined;
  const storyOriginalArchive = await originalArchive.clone();
  const storyRevisedArchive = await revisedArchive.clone();
  storyOriginalArchive.setDocumentXml(
    storyDocumentXmlFromPartRoot(originalDocumentXml, originalBlank ? null : pair.original.xml),
  );
  storyRevisedArchive.setDocumentXml(
    storyDocumentXmlFromPartRoot(revisedDocumentXml, revisedBlank ? null : pair.revised.xml),
  );
  storyOriginalArchive.setFile(
    'word/_rels/document.xml.rels',
    originalBlank
      ? `<Relationships xmlns="${PACKAGE_RELATIONSHIPS_NS}"/>`
      : promotedStoryRelationshipsXml(pair.original.relationshipsXml, pair.original.targetPath),
  );
  storyRevisedArchive.setFile(
    'word/_rels/document.xml.rels',
    revisedBlank
      ? `<Relationships xmlns="${PACKAGE_RELATIONSHIPS_NS}"/>`
      : promotedStoryRelationshipsXml(pair.revised.relationshipsXml, pair.revised.targetPath),
  );
  return {
    index: 0,
    visualIndex: 0,
    partPath: pair.revised.targetPath,
    container: 'ancillaryPart',
    ancillaryMode: originalBlank ? 'inserted' : 'deleted',
    slotLifecycle: true,
    original: await storyOriginalArchive.save(),
    revised: await storyRevisedArchive.save(),
  };
}

async function ancillaryStoryInputs(
  originalArchive: DocxArchive,
  revisedArchive: DocxArchive,
  originalDocumentXml: string,
  revisedDocumentXml: string,
  blankSlotParts: BlankSlotParts,
): Promise<{
  stories: TextBoxStoryInput[];
  validateProjection: boolean;
  hasTextBoxStories: boolean;
  representedChanges: TextBoxStoryComparisonPlan['representedAncillaryChanges'];
  drawingChanges: UnrepresentedChange[];
  drawingAccountedPartPaths: string[];
  drawingAlignedOriginalParts: Map<string, string>;
  /** `drawingAlignedOriginalParts` restricted to parts whose listed drawings describe only their boxes. */
  drawingAccountedOriginalParts: Map<string, string>;
  lifecyclePartPaths: string[];
  /** Section-aligned fallback pairs were taken (`pairSelectedAncillaryStories`). */
  sectionAlignedFallbackApplied: boolean;
}> {
  const [originalState, revisedState] = await Promise.all([
    selectedAncillaryState(originalArchive),
    selectedAncillaryState(revisedArchive),
  ]);
  if (!originalState.bindingAuditValid || !revisedState.bindingAuditValid) {
    return {
      stories: [],
      validateProjection: false,
      hasTextBoxStories: false,
      representedChanges: [],
      drawingChanges: [],
      drawingAccountedPartPaths: [],
      drawingAlignedOriginalParts: new Map(),
      drawingAccountedOriginalParts: new Map(),
      lifecyclePartPaths: [],
      sectionAlignedFallbackApplied: false,
    };
  }
  const topologyMatches = ordinaryStoryTopologyMatches(originalState, revisedState);
  const sectionAligned = topologyMatches
    ? { pairs: [], fallback: undefined }
    : sectionAlignedTextBoxStoryPairs(originalState, revisedState, blankSlotParts);
  let paired = pairSelectedAncillaryStories(
    originalState.stories,
    revisedState.stories,
    topologyMatches,
    sectionAligned.pairs,
    sectionAligned.fallback,
  );
  const lifecycleStories = () => sectionBoundLifecycleStories(
    originalState,
    revisedState,
    paired.pairs,
    paired.unpairedOriginal,
    paired.unpairedRevised,
  );
  let ownedStories = lifecycleStories();
  if (ownedStories.unsupported.length > 0) {
    paired = withStoriesSavedAgain(paired, originalState.stories, revisedState.stories);
    ownedStories = lifecycleStories();
  }
  if (ownedStories.unsupported.length > 0) throw new UnsupportedTextBoxRevisionError(ownedStories.unsupported);
  const { inserted: insertedPartStories, deleted: deletedPartStories } = ownedStories;

  const stories: TextBoxStoryInput[] = [];
  const representedChanges: TextBoxStoryComparisonPlan['representedAncillaryChanges'] = [];
  const drawingChanges: UnrepresentedChange[] = [];
  const drawingAccountedPartPaths: string[] = [];
  const drawingAlignedOriginalParts = new Map<string, string>();
  const drawingAccountedOriginalParts = new Map<string, string>();
  const lifecyclePartPaths: string[] = [];
  for (const pair of paired.pairs) {
    const slotLifecycle = await slotLifecycleStoryInput(
      pair,
      blankSlotParts,
      originalArchive,
      revisedArchive,
      originalDocumentXml,
      revisedDocumentXml,
    );
    if (slotLifecycle) {
      stories.push(slotLifecycle);
      appendAll(representedChanges, pair.revised.bindings.map((binding) => ({
        scope: binding.kind,
        kind: 'changed' as const,
        sectionIndex: binding.sectionOrdinal,
        role: binding.role,
        partPath: pair.revised.targetPath,
      })));
      continue;
    }
    const lifecycle = await lifecycleAncillaryStoryInputs(
      pair,
      topologyMatches,
      originalArchive,
      revisedArchive,
      originalDocumentXml,
      revisedDocumentXml,
    );
    if (lifecycle) {
      appendAll(stories, lifecycle);
      lifecyclePartPaths.push(pair.revised.targetPath);
      appendAll(representedChanges, pair.revised.bindings.map((binding) => ({
        scope: binding.kind,
        kind: 'changed' as const,
        sectionIndex: binding.sectionOrdinal,
        role: binding.role,
        partPath: pair.revised.targetPath,
      })));
      continue;
    }
    // A box stored differently in the two parts takes the revised storage
    // around its original story before anything is compared (#1383).
    const storage = alignAncillaryTextBoxStorage(
      pair.original.xml,
      pair.revised.xml,
      relationshipTargets(pair.original.relationshipsXml),
      relationshipTargets(pair.revised.relationshipsXml),
      pair.revised.targetPath,
    );
    const original = storage.boxes.length > 0
      ? { ...pair.original, xml: storage.xml, textBoxes: partTextBoxes(storage.xml) }
      : pair.original;
    // A box whose drawing changed (a resize, a move) is spliced into the
    // revised drawing and listed with the `drawing` scope (#1382), so the
    // part's ordinary text is compared against the original with those
    // drawings already aligned. Comparing the unaligned scaffold would skip
    // the ordinary story whenever a box beside it was resized, leaving the
    // ordinary edit untracked (#1448).
    const shapedBoxes: Array<{ index: number; change: DrawingShapeChange }> = [];
    if (original.textBoxes.length === pair.revised.textBoxes.length) {
      for (let index = 0; index < original.textBoxes.length; index += 1) {
        const originalTextBox = original.textBoxes[index]!;
        const revisedTextBox = pair.revised.textBoxes[index]!;
        const shapeChange = drawingShapeChange(originalTextBox, revisedTextBox);
        if (
          shapeChange &&
          copyIdentityTokens(originalTextBox).join('|') === copyIdentityTokens(revisedTextBox).join('|')
        ) {
          shapedBoxes.push({ index, change: shapeChange });
        }
      }
    }
    const drawingAlignedXml = shapedBoxes.length > 0
      ? partXmlWithRevisedDrawings(
        original.xml,
        pair.revised.xml,
        shapedBoxes.map(({ index }) => index),
      )
      : original.xml;
    const ordinaryOriginalXml = drawingAlignedXml ?? original.xml;
    // A listed drawing describes only its own box: a group, another shape
    // beside it or a shared template it changed keeps the part's own entry.
    const drawingsDescribeOnlyTheirBoxes = shapedBoxes.every(({ index, change }) =>
      isSoleDrawingShape(original.textBoxes[index]!, change.originalContainer) &&
      isSoleDrawingShape(pair.revised.textBoxes[index]!, change.revisedContainer) &&
      shapeTemplatesAgree(change.originalContainer, change.revisedContainer));
    if (
      storiesShareSlots(pair, topologyMatches)
      && original.ordinaryContent !== pair.revised.ordinaryContent
      && (shapedBoxes.length === 0
        || ordinaryStoryContentFingerprint(ordinaryOriginalXml) !== pair.revised.ordinaryContent)
      && ordinaryStoryScaffoldsMatch(ordinaryOriginalXml, pair.revised.xml)
    ) {
      const originalTargets = relationshipTargets(original.relationshipsXml);
      const revisedTargets = relationshipTargets(pair.revised.relationshipsXml);
      const originalRoot = parseXml(original.xml).documentElement;
      const revisedRoot = parseXml(pair.revised.xml).documentElement;
      const originalClosure = relationshipClosureFingerprint(originalRoot, originalTargets);
      const revisedClosure = relationshipClosureFingerprint(revisedRoot, revisedTargets);
      if (
        originalClosure !== undefined
        && revisedClosure !== undefined
        && originalClosure === revisedClosure
      ) {
        const storyOriginalArchive = await originalArchive.clone();
        const storyRevisedArchive = await revisedArchive.clone();
        storyOriginalArchive.setDocumentXml(storyDocumentXmlFromPartRoot(
          originalDocumentXml,
          partXmlWithRevisedTextBoxes(ordinaryOriginalXml, pair.revised.xml),
        ));
        storyRevisedArchive.setDocumentXml(storyDocumentXmlFromPartRoot(
          revisedDocumentXml,
          pair.revised.xml,
        ));
        storyOriginalArchive.setFile(
          'word/_rels/document.xml.rels',
          promotedStoryRelationshipsXml(original.relationshipsXml, original.targetPath),
        );
        storyRevisedArchive.setFile(
          'word/_rels/document.xml.rels',
          promotedStoryRelationshipsXml(pair.revised.relationshipsXml, pair.revised.targetPath),
        );
        stories.push({
          index: 0,
          visualIndex: 0,
          partPath: pair.revised.targetPath,
          originalPartPath: original.targetPath,
          container: 'ancillaryPart',
          ancillaryMode: 'ordinary',
          original: await storyOriginalArchive.save(),
          revised: await storyRevisedArchive.save(),
        });
        if (drawingsDescribeOnlyTheirBoxes) {
          appendAll(representedChanges, pair.revised.bindings.map((binding) => ({
            scope: binding.kind,
            kind: 'changed' as const,
            sectionIndex: binding.sectionOrdinal,
            role: binding.role,
            partPath: pair.revised.targetPath,
          })));
        }
      }
    }
    const originalVisualOrdinals = partVisualTextBoxOrdinals(original.xml);
    const originalLocations = originalBoxLocations(parseXml(original.xml));
    const visualOrdinals = partVisualTextBoxOrdinals(pair.revised.xml);
    if (original.textBoxes.length !== pair.revised.textBoxes.length) {
      const rawIndex = Math.min(
        original.textBoxes.length,
        pair.revised.textBoxes.length,
      );
      throw new UnsupportedTextBoxRevisionError([{
        index: visualOrdinals[rawIndex] ?? rawIndex,
        partPath: pair.revised.targetPath,
        reason: 'inserted or deleted ancillary text-box topology is not supported',
      }]);
    }

    const divergentPosition = divergentStorageShapePosition(
      originalVisualOrdinals,
      visualOrdinals,
    );
    if (divergentPosition !== undefined) {
      throw new UnsupportedTextBoxRevisionError([{
        index: Math.min(
          originalVisualOrdinals[divergentPosition] ?? divergentPosition,
          visualOrdinals[divergentPosition] ?? divergentPosition,
        ),
        partPath: pair.revised.targetPath,
        reason: DIVERGENT_STORAGE_SHAPE_REASON,
      }]);
    }
    // The closure compares relationship semantics (type, target, mode), which
    // is what rebinding the compared story to its owner needs. A picture or
    // object whose payload changed under the same semantics is admitted: the
    // story comparison carries it, and `auditPicturePayloads` lists it in
    // `unrepresentedChanges` after the comparison, instead of the whole
    // comparison being refused (#1430).
    const originalTargets = relationshipTargets(original.relationshipsXml);
    const revisedTargets = relationshipTargets(pair.revised.relationshipsXml);
    for (let index = 0; index < original.textBoxes.length; index += 1) {
      const originalTextBox = original.textBoxes[index]!;
      const revisedTextBox = pair.revised.textBoxes[index]!;
      // A header or footer story is spliced into the revised part, so its
      // drawing is the revised one whether or not its text changed. Neither
      // can be tracked there, so both are listed (#1382).
      // Boxes reach this path only when identity pairing matched them in
      // order; a box with another identity is replaced by
      // `lifecycleAncillaryStoryInputs` (#1384), so this guards only a pair
      // whose identifiers differ in a way pairing still accepted.
      const shapeChange = drawingShapeChange(originalTextBox, revisedTextBox);
      const replacedDrawing = shapeChange !== undefined &&
        copyIdentityTokens(originalTextBox).join('|') !== copyIdentityTokens(revisedTextBox).join('|');
      const originalRelationshipClosure = relationshipClosureFingerprint(
        originalTextBox,
        originalTargets,
      );
      const revisedRelationshipClosure = relationshipClosureFingerprint(
        revisedTextBox,
        revisedTargets,
      );
      // As for body boxes: identical markup over a changed closure is a
      // change, and a changed closure is compared, its relationships
      // imported into this part's own `.rels` by the splice (#1381).
      if (
        canonicalNode(originalTextBox) === canonicalNode(revisedTextBox) &&
        originalRelationshipClosure === revisedRelationshipClosure
      ) {
        continue;
      }
      const reason =
        unsupportedStoryReason(originalTextBox) ??
        unsupportedStoryReason(revisedTextBox) ??
        (originalRelationshipClosure === undefined ||
        revisedRelationshipClosure === undefined
          ? 'the ancillary text-box relationship closure could not be resolved'
          : undefined) ??
        scaffoldPairingReason(
          originalTextBox,
          revisedTextBox,
          'the ancillary VML shape scaffold could not be paired',
        ) ??
        (replacedDrawing
          ? 'the ancillary text-box scaffold names a different drawing (its anchor identity changed)'
          : undefined);
      if (reason) {
        throw new UnsupportedTextBoxRevisionError([{
          index: visualOrdinals[index] ?? index,
          partPath: pair.revised.targetPath,
          reason,
          originalParagraphId: textBoxParagraphId(originalTextBox),
          revisedParagraphId: textBoxParagraphId(revisedTextBox),
        }]);
      }

      const storyOriginalArchive = await originalArchive.clone();
      const storyRevisedArchive = await revisedArchive.clone();
      storyOriginalArchive.setDocumentXml(
        storyDocumentXmlFromPart(
          originalDocumentXml,
          original.xml,
          index,
        ),
      );
      storyRevisedArchive.setDocumentXml(
        storyDocumentXmlFromPart(
          revisedDocumentXml,
          pair.revised.xml,
          index,
        ),
      );
      storyOriginalArchive.setFile(
        'word/_rels/document.xml.rels',
        promotedStoryRelationshipsXml(original.relationshipsXml, original.targetPath),
      );
      storyRevisedArchive.setFile(
        'word/_rels/document.xml.rels',
        promotedStoryRelationshipsXml(pair.revised.relationshipsXml, pair.revised.targetPath),
      );
      stories.push({
        index,
        visualIndex: visualOrdinals[index] ?? index,
        originalVisualIndex: originalLocations[index],
        originalPartPath: original.targetPath,
        partPath: pair.revised.targetPath,
        container: 'textBox',
        original: await storyOriginalArchive.save(),
        revised: await storyRevisedArchive.save(),
      });
    }
    if (shapedBoxes.length > 0 || storage.boxes.length > 0) {
      const alignedXml = drawingAlignedXml;
      if (alignedXml !== undefined) {
        drawingAlignedOriginalParts.set(original.targetPath, alignedXml);
        // Its listed drawings name every drawing difference of the part, so
        // the part's header/footer entries are judged against the original
        // with those drawings aligned (#1487).
        if (drawingsDescribeOnlyTheirBoxes) drawingAccountedOriginalParts.set(original.targetPath, alignedXml);
        // The part's entry is represented when its stories and drawings are
        // all it changed: the stories are tracked (and projection-checked),
        // the drawings listed. A drawing that draws more than its box (a
        // group, another shape beside it) keeps the part's own entry too.
        if (
          drawingsDescribeOnlyTheirBoxes &&
          canonicalNode(
            parseXml(partXmlWithRevisedTextBoxes(alignedXml, pair.revised.xml)).documentElement,
          ) === pair.revised.canonical
        ) {
          drawingAccountedPartPaths.push(pair.revised.targetPath);
          appendAll(representedChanges, pair.revised.bindings.map((binding) => ({
            scope: binding.kind,
            kind: 'changed' as const,
            sectionIndex: binding.sectionOrdinal,
            role: binding.role,
            partPath: pair.revised.targetPath,
          })));
        }
      }
      const reports: Array<{ visualIndex: number; element: UnrepresentedDrawingChange['element']; name?: string }> =
        storage.boxes.filter(({ visible }) => visible);
      const reported = new Set(reports.map(({ visualIndex }) => visualIndex));
      for (const { index } of shapedBoxes) {
        const visualIndex = visualOrdinals[index] ?? index;
        if (reported.has(visualIndex)) continue;
        const change = shapedBoxes.find((box) =>
          (visualOrdinals[box.index] ?? box.index) === visualIndex && box.change.visible)?.change;
        if (!change) continue;
        reported.add(visualIndex);
        const name = shapedBoxes
          .filter((box) => (visualOrdinals[box.index] ?? box.index) === visualIndex)
          .map((box) => box.change.name)
          .find((candidate) => candidate !== undefined);
        reports.push({ visualIndex, element: change.element, ...(name !== undefined ? { name } : {}) });
      }
      reports.sort((left, right) => left.visualIndex - right.visualIndex);
      for (const { visualIndex, element, name } of reports) {
        for (const binding of pair.revised.bindings) {
          drawingChanges.push({
            scope: 'drawing',
            kind: 'changed',
            sectionIndex: binding.sectionOrdinal,
            role: binding.role,
            drawing: {
              story: binding.kind,
              partPath: pair.revised.targetPath,
              index: visualIndex,
              element,
              ...(name !== undefined ? { name } : {}),
            },
          });
        }
      }
    }
  }

  for (const story of insertedPartStories) {
    const storyOriginalArchive = await originalArchive.clone();
    const storyRevisedArchive = await revisedArchive.clone();
    storyOriginalArchive.setDocumentXml(
      storyDocumentXmlFromPartRoot(originalDocumentXml, null),
    );
    storyRevisedArchive.setDocumentXml(
      storyDocumentXmlFromPartRoot(revisedDocumentXml, story.xml),
    );
    storyOriginalArchive.setFile(
      'word/_rels/document.xml.rels',
      `<Relationships xmlns="${PACKAGE_RELATIONSHIPS_NS}"/>`,
    );
    storyRevisedArchive.setFile(
      'word/_rels/document.xml.rels',
      promotedStoryRelationshipsXml(story.relationshipsXml, story.targetPath),
    );
    stories.push({
      index: 0,
      visualIndex: 0,
      partPath: story.targetPath,
      container: 'ancillaryPart',
      ancillaryMode: 'inserted',
      original: await storyOriginalArchive.save(),
      revised: await storyRevisedArchive.save(),
    });
  }

  for (const story of deletedPartStories) {
    const storyOriginalArchive = await originalArchive.clone();
    const storyRevisedArchive = await revisedArchive.clone();
    storyOriginalArchive.setDocumentXml(
      storyDocumentXmlFromPartRoot(originalDocumentXml, story.xml),
    );
    storyRevisedArchive.setDocumentXml(
      storyDocumentXmlFromPartRoot(revisedDocumentXml, null),
    );
    storyOriginalArchive.setFile(
      'word/_rels/document.xml.rels',
      promotedStoryRelationshipsXml(story.relationshipsXml, story.targetPath),
    );
    storyRevisedArchive.setFile(
      'word/_rels/document.xml.rels',
      `<Relationships xmlns="${PACKAGE_RELATIONSHIPS_NS}"/>`,
    );
    stories.push({
      index: 0,
      visualIndex: 0,
      partPath: story.targetPath,
      container: 'ancillaryPart',
      ancillaryMode: 'deleted',
      selectedSlots: story.bindings.map(({ sectionOrdinal, kind, role }) => ({
        sectionOrdinal,
        kind,
        role,
      })),
      original: await storyOriginalArchive.save(),
      revised: await storyRevisedArchive.save(),
    });
  }

  return {
    stories,
    validateProjection:
      paired.pairs.some(
        (pair) =>
          pair.original.textBoxes.length > 0 &&
          pair.original.targetPath !== pair.revised.targetPath,
      ) ||
      paired.unpairedOriginal.some((story) => story.textBoxes.length > 0) ||
      paired.unpairedRevised.some((story) => story.textBoxes.length > 0) ||
      stories.length > 0,
    hasTextBoxStories: stories.some((story) => story.container === 'textBox'),
    drawingChanges,
    drawingAccountedPartPaths,
    drawingAlignedOriginalParts,
    drawingAccountedOriginalParts,
    lifecyclePartPaths,
    sectionAlignedFallbackApplied: paired.sectionAlignedFallbackApplied,
    representedChanges: [
      ...representedChanges,
      ...insertedPartStories.flatMap((story) =>
        story.bindings.map((binding) => ({
        scope: binding.kind,
        kind: 'added' as const,
        sectionIndex: binding.sectionOrdinal,
        role: binding.role,
        partPath: story.targetPath,
        })),
      ),
      ...deletedPartStories.flatMap((story) =>
        story.bindings.map((binding) => ({
          scope: binding.kind,
          kind: 'removed' as const,
          sectionIndex: binding.sectionOrdinal,
          role: binding.role,
          partPath: story.targetPath,
        })),
      ),
    ],
  };
}

/** Whether a story part already carries tracked-change markup (§17.13.5). */
function holdsTrackedRevision(partXml: string): boolean {
  const document = parseXml(partXml);
  return TRACKED_CHANGE_ELEMENT_NAMES.some((name) => document.getElementsByTagNameNS(OOXML.W_NS, name).length > 0);
}

/**
 * Ordinary header/footer stories paired through the section alignment the
 * outer comparison emitted (`sectionAlignedStoryPairing.ts`), for every part
 * the topology-matched pass in `ancillaryStoryInputs` left alone.
 *
 * A story's identity is its effective slot (section × kind × role after
 * inheritance), not its part name or whether a section names it or inherits
 * it. Reject All of `compared` has the original's sections and Accept All the
 * revised document's, so a section added or removed, a page-size or
 * orientation change, or a `w:titlePg` / `w:evenAndOddHeaders` switch no
 * longer stops a header/footer text edit from being tracked.
 *
 * Only plain stories qualify: neither side may hold a text box (those keep the
 * #1204 checks), the compared part must still be the revised part as the outer
 * comparison left it, and the two stories must share the admitted scaffold and
 * relationship closure, as for topology-matched stories. Across an added or
 * removed section break, two shown stories whose scaffolds differ are
 * compared whole instead (`TextBoxStoryInput.replacedStoryXml`, #1475).
 * `handledOutputPaths`
 * names compared parts another story (text box, lifecycle, topology-matched)
 * already writes.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.1
 * @see https://github.com/UseJunior/safe-docx/issues/1390
 * @see https://github.com/UseJunior/safe-docx/issues/1475
 */
export async function sectionAlignedOrdinaryStoryInputs(
  original: Buffer,
  revised: Buffer,
  compared: Buffer,
  handledOutputPaths: ReadonlySet<string>,
): Promise<{
  stories: TextBoxStoryInput[];
  representedSectionKinds: Array<{ sectionIndex: number; kind: 'header' | 'footer' }>;
}> {
  const none = { stories: [], representedSectionKinds: [] };
  const [originalArchive, revisedArchive, comparedArchive] = await Promise.all([
    DocxArchive.load(original),
    DocxArchive.load(revised),
    DocxArchive.load(compared),
  ]);
  const [originalState, revisedState] = await Promise.all([
    selectedAncillaryState(originalArchive),
    selectedAncillaryState(revisedArchive),
  ]);
  if (!originalState.bindingAuditValid || !revisedState.bindingAuditValid) return none;
  // Nothing to pair when every revised story has an identical original one
  // and both documents show the same stories on the same pages.
  const canonicalByPath = (state: SelectedAncillaryState): Map<string, string> =>
    new Map(state.stories.map((story) => [story.targetPath, story.canonical]));
  const pageInventory = async (archive: DocxArchive, state: SelectedAncillaryState): Promise<string> => {
    const canonical = canonicalByPath(state);
    const bindings = resolveEffectiveStoryBindings({
      documentXml: state.documentXml,
      relationshipsXml: await archive.getFile('word/_rels/document.xml.rels'),
      settingsXml: await readSettingsXml(archive),
    });
    return JSON.stringify([
      ...bindings.slots.map((slot) => [slot.displayed, slot.targetPath && canonical.get(slot.targetPath)]),
      ...pageStorySlots(bindings).map(({ slot }) => slot.targetPath && canonical.get(slot.targetPath)),
    ]);
  };
  if (await pageInventory(originalArchive, originalState) === await pageInventory(revisedArchive, revisedState)) {
    return none;
  }

  const bindingsOf = async (
    archive: DocxArchive,
    project: (xml: string) => string,
  ): Promise<ReturnType<typeof resolveEffectiveStoryBindings>> =>
    resolveEffectiveStoryBindings({
      documentXml: project(await archive.getDocumentXml()),
      relationshipsXml: await archive.getFile('word/_rels/document.xml.rels'),
      settingsXml: await readSettingsXml(archive),
    });
  const [originalBindings, revisedBindings, rejectedBindings, acceptedBindings] = await Promise.all([
    bindingsOf(originalArchive, rejectAllChanges),
    bindingsOf(revisedArchive, acceptAllChanges),
    bindingsOf(comparedArchive, rejectAllChanges),
    bindingsOf(comparedArchive, acceptAllChanges),
  ]);
  if (![originalBindings, revisedBindings, rejectedBindings, acceptedBindings].every((bindings) => bindings.ok)) {
    return none;
  }

  const resolvedStory = createResolvedStoryReader();

  const storyIdentities = async (
    label: string,
    archive: DocxArchive,
    bindings: ReturnType<typeof resolveEffectiveStoryBindings>[],
  ): Promise<Map<string, string>> => {
    const identities = new Map<string, string>();
    for (const path of new Set(bindings.flatMap((entry) => entry.slots.map((slot) => slot.targetPath)))) {
      if (path === undefined) continue;
      const xml = await archive.getFile(path);
      if (xml === null || isBlankStoryPart(xml)) {
        identities.set(path, BLANK_STORY_IDENTITY);
        continue;
      }
      // An unresolvable reference never matches anything, so no slot showing
      // it is treated as represented.
      identities.set(path, (await resolvedStory(archive, path, xml))?.semantic ?? `unresolved:${label}:${path}`);
    }
    return identities;
  };
  const [originalParts, revisedParts, comparedParts] = await Promise.all([
    storyIdentities('original', originalArchive, [originalBindings]),
    storyIdentities('revised', revisedArchive, [revisedBindings]),
    storyIdentities('compared', comparedArchive, [rejectedBindings, acceptedBindings]),
  ]);
  const identityOf = (identities: ReadonlyMap<string, string>): ((path: string | undefined) => string) =>
    (path) => (path === undefined ? BLANK_STORY_IDENTITY : identities.get(path) ?? BLANK_STORY_IDENTITY);
  const originalStories = new Map(originalState.stories.map((story) => [story.targetPath, story]));
  const revisedStories = new Map(revisedState.stories.map((story) => [story.targetPath, story]));
  const comparedIdentity = identityOf(comparedParts);
  const revisedIdentity = identityOf(revisedParts);

  // What each story's references resolve to, in document order. The story
  // comparison carries the original's references into the Reject All view
  // only when the two stories reference the same things in the same order.
  const referencesOf = async (
    archive: DocxArchive,
    stories: ReadonlyMap<string, { xml: string }>,
  ): Promise<Map<string, string | undefined>> => {
    const references = new Map<string, string | undefined>();
    for (const [path, story] of stories) references.set(path, (await resolvedStory(archive, path, story.xml))?.references);
    return references;
  };
  const [originalReferences, revisedReferences] = await Promise.all([
    referencesOf(originalArchive, originalStories),
    referencesOf(revisedArchive, revisedStories),
  ]);

  // Pairs `eligible` admitted as whole replacements, keyed compared/original.
  const replacedPairs = new Set<string>();
  const sectionCountChanged = originalBindings.sectionCount !== revisedBindings.sectionCount;
  // Only stories some page shows are re-pointed; a story bound to a slot no
  // page displays keeps the ordinary pairing.
  const pageShown = (bindings: ReturnType<typeof resolveEffectiveStoryBindings>): Set<string | undefined> =>
    new Set(pageStorySlots(bindings).map(({ slot }) => slot.targetPath));
  const originalPageShown = pageShown(originalBindings);
  const revisedPageShown = pageShown(revisedBindings);
  const eligible = (comparedPath: string, originalPath: string): boolean => {
    const originalStory = originalStories.get(originalPath);
    const revisedStory = revisedStories.get(comparedPath);
    if (!originalStory || !revisedStory || handledOutputPaths.has(comparedPath)) return false;
    if (originalStory.kind !== revisedStory.kind) return false;
    if (originalStory.textBoxes.length > 0 || revisedStory.textBoxes.length > 0) return false;
    // The compared part must still be the revised part: the redline goes there.
    if (comparedIdentity(comparedPath) !== revisedIdentity(comparedPath)) return false;
    if (originalStory.ordinaryContent === revisedStory.ordinaryContent) return false;
    if (!ordinaryStoryScaffoldsMatch(originalStory.xml, revisedStory.xml)) {
      // Across an added or removed section break, a page can be re-pointed
      // between stories whose scaffolds differ (NVCA's signature-page footer
      // beside its page-number footer, #1475). Such a pair is compared whole:
      // the revised story is marked inserted and the original one copied in
      // as deleted. The copy may not carry a relationship reference, both
      // stories must hold only blocks lifecycle marking tracks, and neither
      // may already hold tracked changes, which a whole replacement would
      // not preserve.
      if (
        sectionCountChanged &&
        !holdsTrackedRevision(originalStory.xml) &&
        !holdsTrackedRevision(revisedStory.xml) &&
        originalPageShown.has(originalPath) &&
        revisedPageShown.has(comparedPath) &&
        holdsLifecycleTrackableBlocks(revisedStory.xml) &&
        holdsLifecycleTrackableBlocks(originalStory.xml) &&
        copyableDisplacedBlocks(rejectAllChanges(originalStory.xml)) !== undefined
      ) {
        replacedPairs.add(`${comparedPath}\u0000${originalPath}`);
        return true;
      }
      return false;
    }
    // Both stories must reference the same resolved targets (internal
    // targets by content, VML o:relid included) ...
    const originalResolved = originalReferences.get(originalPath);
    if (originalResolved === undefined || originalResolved !== revisedReferences.get(comparedPath)) return false;
    // ... and the relationship closure the story splice remaps (#713) must
    // read them too; it reads unprefixed relationship parts only.
    const originalClosure = relationshipClosureFingerprint(
      parseXml(originalStory.xml).documentElement,
      relationshipTargets(originalStory.relationshipsXml),
    );
    const revisedClosure = relationshipClosureFingerprint(
      parseXml(revisedStory.xml).documentElement,
      relationshipTargets(revisedStory.relationshipsXml),
    );
    return originalClosure !== undefined && originalClosure === revisedClosure;
  };

  const pairing = pairStoriesThroughSectionAlignment({
    rejected: rejectedBindings,
    original: originalBindings,
    accepted: acceptedBindings,
    revised: revisedBindings,
    originalIdentity: identityOf(originalParts),
    revisedIdentity,
    comparedIdentity,
    eligible,
  });
  if (pairing.pairs.size === 0) return none;

  const originalDocumentXml = await originalArchive.getDocumentXml();
  const revisedDocumentXml = await revisedArchive.getDocumentXml();
  const stories: TextBoxStoryInput[] = [];
  for (const [comparedPath, originalPath] of pairing.pairs) {
    const originalStory = originalStories.get(originalPath)!;
    const revisedStory = revisedStories.get(comparedPath)!;
    const storyOriginalArchive = await originalArchive.clone();
    const storyRevisedArchive = await revisedArchive.clone();
    const replaced = replacedPairs.has(`${comparedPath}\u0000${originalPath}`);
    storyOriginalArchive.setDocumentXml(
      storyDocumentXmlFromPartRoot(originalDocumentXml, replaced ? null : originalStory.xml),
    );
    storyRevisedArchive.setDocumentXml(storyDocumentXmlFromPartRoot(revisedDocumentXml, revisedStory.xml));
    storyOriginalArchive.setFile(
      'word/_rels/document.xml.rels',
      replaced
        ? `<Relationships xmlns="${PACKAGE_RELATIONSHIPS_NS}"/>`
        : promotedStoryRelationshipsXml(originalStory.relationshipsXml, originalPath),
    );
    storyRevisedArchive.setFile(
      'word/_rels/document.xml.rels',
      promotedStoryRelationshipsXml(revisedStory.relationshipsXml, comparedPath),
    );
    stories.push({
      index: 0,
      visualIndex: 0,
      partPath: comparedPath,
      originalPartPath: originalPath,
      container: 'ancillaryPart',
      ...(replaced
        ? { ancillaryMode: 'inserted' as const, replacedStoryXml: rejectAllChanges(originalStory.xml) }
        : { ancillaryMode: 'ordinary' as const }),
      original: await storyOriginalArchive.save(),
      revised: await storyRevisedArchive.save(),
    });
  }
  return { stories, representedSectionKinds: pairing.representedSectionKinds };
}

const BINDING_ORIGIN_NS = 'urn:usejunior:safe-docx:story-binding-origin';
const BINDING_ORIGIN_ATTRIBUTE = 'sdxBindingOrigin:section';

function liveSectionPropertiesInAuditOrder(document: Document): Element[] {
  return Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'sectPr')).filter(
    (sectPr) => !hasAncestorLocalName(sectPr, 'sectPrChange'),
  );
}

function isHeaderFooterReference(element: Element): boolean {
  return element.namespaceURI === OOXML.W_NS &&
    (element.localName === 'headerReference' || element.localName === 'footerReference');
}

/**
 * Records, on a copy of the main document, which section each live
 * `w:sectPr` and each of its header/footer references started in. The
 * appliers clone a removed boundary's references onto the following section
 * (Word's carry, #1144), and a clone keeps the attribute, so after Accept All
 * or Reject All a reference whose origin differs from its section's was
 * carried there. The copy is only ever projected and read, never published.
 */
function withSectionReferenceOrigins(documentXml: string): string {
  const document = parseXml(documentXml);
  for (const [ordinal, sectPr] of liveSectionPropertiesInAuditOrder(document).entries()) {
    sectPr.setAttributeNS(BINDING_ORIGIN_NS, BINDING_ORIGIN_ATTRIBUTE, String(ordinal));
    for (const reference of directChildElements(sectPr).filter(isHeaderFooterReference)) {
      reference.setAttributeNS(BINDING_ORIGIN_NS, BINDING_ORIGIN_ATTRIBUTE, String(ordinal));
    }
  }
  return serializer.serializeToString(document);
}

/**
 * Slots (`section:kind:role`) of a projected, origin-tagged document whose
 * reference was carried onto that section from a removed boundary.
 */
function carriedReferenceSlots(projectedDocumentXml: string): Set<string> {
  const carried = new Set<string>();
  const document = parseXml(projectedDocumentXml);
  for (const [sectionOrdinal, sectPr] of liveSectionPropertiesInAuditOrder(document).entries()) {
    const host = sectPr.getAttributeNS(BINDING_ORIGIN_NS, 'section');
    for (const reference of directChildElements(sectPr).filter(isHeaderFooterReference)) {
      const origin = reference.getAttributeNS(BINDING_ORIGIN_NS, 'section');
      if (!host || !origin || host === origin) continue;
      const role = reference.getAttributeNS(OOXML.W_NS, 'type') || reference.getAttribute('w:type') || '';
      carried.add(`${sectionOrdinal}:${reference.localName === 'headerReference' ? 'header' : 'footer'}:${role}`);
    }
  }
  return carried;
}

/**
 * Part paths that Reject All of `compared` still binds to a section.
 *
 * The projection applies Word's carry (#1144): rejecting an inserted section
 * boundary moves its references onto a following section that has none. With
 * `ignoreCarriedReferences`, those carried references do not count. The
 * comparison passes it for its own output, where an inserted lifecycle story
 * reached only through a carried reference is marked as a whole insertion and
 * so projects to a blank story on that section; what the section then shows is
 * checked against the original by `assertAncillaryTextBoxStoryProjection`. A
 * reference that Reject All keeps in place (a `w:sectPrChange` snapshot cannot
 * remove one, #944) still counts.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @see https://github.com/UseJunior/safe-docx/issues/1204
 */
export async function rejectedSelectedAncillaryStoryPaths(
  compared: Buffer,
  options: { ignoreCarriedReferences?: boolean } = {},
): Promise<Set<string>> {
  const archive = await DocxArchive.load(compared);
  const documentXml = rejectAllChanges(
    withSectionReferenceOrigins(await archive.getDocumentXml()),
  );
  const relationshipsXml = await archive.getFile('word/_rels/document.xml.rels');
  const carried = options.ignoreCarriedReferences
    ? carriedReferenceSlots(documentXml)
    : new Set<string>();
  return new Set(
    auditSectPr(documentXml, relationshipsXml).bindings
      .filter((binding) => !carried.has(storySlotKey(binding)))
      .map((binding) => binding.targetPath),
  );
}

/**
 * Locate each `deleted` lifecycle story in the outer compared package.
 *
 * The outer comparison keeps the removed section's selection reachable from
 * revision markup (a deleted paragraph mark's `w:sectPr`; a `w:sectPrChange`
 * snapshot is `CT_SectPrBase` and cannot carry it, see #944), and imports the
 * selected part wherever the package
 * allocator placed it. A story is representable only when reject-all of the
 * outer document shows one part in every one of its original slots (after
 * inheritance) and accept-all keeps no reference of its own to that part;
 * otherwise a tracked deletion would not project to the original/revised
 * states and the story is left unrepresented. Returns the output part path
 * per representable story.
 *
 * Both projections apply Word's carry (#1144). Accepting the removed boundary
 * can carry its reference onto a following section with none of its own;
 * that reference does not count against the story, whose content is then a
 * whole tracked deletion and projects to a blank story on that section.
 * `assertAncillaryTextBoxStoryProjection` checks what each section shows.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.6.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @see https://github.com/UseJunior/safe-docx/issues/754
 * @see https://github.com/UseJunior/safe-docx/issues/1204
 */
export async function deletedAncillaryStoryOutputPaths(
  compared: Buffer,
  stories: readonly TextBoxStoryInput[],
): Promise<Map<TextBoxStoryInput, string>> {
  const resolved = new Map<TextBoxStoryInput, string>();
  const candidates = stories.filter((story) => story.ancillaryMode === 'deleted');
  if (candidates.length === 0) return resolved;
  const archive = await DocxArchive.load(compared);
  const documentXml = withSectionReferenceOrigins(await archive.getDocumentXml());
  const relationshipsXml = await archive.getFile('word/_rels/document.xml.rels');
  const rejected = resolveEffectiveStoryBindings({
    documentXml: rejectAllChanges(documentXml),
    relationshipsXml,
  });
  const acceptedXml = acceptAllChanges(documentXml);
  const carried = carriedReferenceSlots(acceptedXml);
  const acceptedPaths = new Set(
    auditSectPr(acceptedXml, relationshipsXml).bindings
      .filter((binding) => !carried.has(storySlotKey(binding)))
      .map((binding) => binding.targetPath),
  );
  for (const story of candidates) {
    const paths = new Set(
      (story.selectedSlots ?? []).map((slot) => effectiveStorySlot(rejected, slot)?.targetPath),
    );
    const [outputPath] = paths;
    if (
      paths.size !== 1 ||
      outputPath === undefined ||
      acceptedPaths.has(outputPath) ||
      !archive.hasFile(outputPath)
    ) {
      continue;
    }
    resolved.set(story, outputPath);
  }
  return resolved;
}

/**
 * Align every paired body box the two documents store differently, in the
 * original document, and say what it changed.
 *
 * A box paired across storage shapes (`sameBoxStoredDifferently`) whose text
 * changed, or whose spelling both sides store did not change, takes the
 * revised storage around its original story (`textBoxStorageAlignment`), so
 * its text is tracked inside the box in every stored copy and a re-save by a
 * newer Word — the same box, now twinned — shows no text revision. The added
 * or dropped spelling is listed with the `drawing` scope, as any drawing the
 * redline carries without markup is (#1382). A box whose shared spelling
 * alone changed, or whose storage cannot be carried, stays a native
 * replacement in the outer comparison.
 *
 * @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
 * @conformance ECMA-376 edition 5, Part 1 § 20.4.2.38
 * @see https://github.com/UseJunior/safe-docx/issues/1383
 */
function alignBodyTextBoxStorage(
  originalDocument: Document,
  revisedDocument: Document,
  originalTargets: ReadonlyMap<string, string>,
  revisedTargets: ReadonlyMap<string, string>,
): { aligned: boolean; drawingChanges: UnrepresentedChange[]; originalDocumentXml?: string } {
  const rawIndexOf = (document: Document): Map<Element, number> =>
    new Map(Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'))
      .map((copy, rawIndex) => [copy, rawIndex]));
  const revisedGroups = textBoxGroups(revisedDocument);
  const originalCandidates = textBoxPairingCandidates(
    textBoxGroups(originalDocument),
    rawIndexOf(originalDocument),
  );
  const revisedCandidates = textBoxPairingCandidates(revisedGroups, rawIndexOf(revisedDocument));
  const visualOrdinals = visualTextBoxOrdinals(revisedDocument);
  const revisedRawIndex = rawIndexOf(revisedDocument);
  const drawingChanges: UnrepresentedChange[] = [];
  let aligned = false;
  for (const [originalIndex, revisedIndex] of pairTextBoxCandidates(originalCandidates, revisedCandidates).pairs) {
    const original = originalCandidates[originalIndex]!;
    const revised = revisedCandidates[revisedIndex]!;
    // Only a box the two documents identify as the same box is re-stored;
    // anonymous boxes paired by position alone stay native replacements.
    if (original.storage === revised.storage || !original.tokens?.length || !revised.tokens?.length) continue;
    const rendered = revisedGroups.find((group) => revised.copies.includes(group.selected))?.selected
      ?? revised.copies[0]!;
    const alignment = textBoxStorageAlignment(
      original.copies,
      revised.copies,
      rendered,
      originalTargets,
      revisedTargets,
    );
    if (!alignment || (alignment.textUnchanged && alignment.sharedChanged)) continue;
    alignment.apply();
    aligned = true;
    if (!alignment.visible) continue;
    const rawIndex = revisedRawIndex.get(rendered)!;
    drawingChanges.push({
      scope: 'drawing',
      kind: 'changed',
      sectionIndex: sectionIndexOf(alignment.renderedContainer),
      drawing: {
        story: 'body',
        partPath: 'word/document.xml',
        index: visualOrdinals[rawIndex] ?? rawIndex,
        element: alignment.renderedContainer.localName as UnrepresentedDrawingChange['element'],
        ...(alignment.name !== undefined ? { name: alignment.name } : {}),
      },
    });
  }
  return aligned
    ? { aligned, drawingChanges, originalDocumentXml: serializer.serializeToString(originalDocument) }
    : { aligned, drawingChanges };
}

/**
 * Split supported changed VML text boxes into independent WordprocessingML
 * stories and neutralize them for the outer-body comparison.
 *
 * @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
 * @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
 * @see https://github.com/UseJunior/safe-docx/issues/713
 */
export async function prepareTextBoxStoryComparison(
  original: Buffer,
  revised: Buffer,
  blankSlotParts: BlankSlotParts = NO_BLANK_SLOT_PARTS,
): Promise<TextBoxStoryComparisonPlan | undefined> {
  const originalArchive = await DocxArchive.load(original);
  const revisedArchive = await DocxArchive.load(revised);
  const originalDocumentXml = await originalArchive.getDocumentXml();
  const revisedDocumentXml = await revisedArchive.getDocumentXml();
  const ancillary = await ancillaryStoryInputs(
    originalArchive,
    revisedArchive,
    originalDocumentXml,
    revisedDocumentXml,
    blankSlotParts,
  );
  // Relationship semantics only: a payload changed under the same semantics
  // is carried by the story comparison and listed by `auditPicturePayloads`
  // rather than refusing the comparison (#1430).
  const originalRelationshipTargets = relationshipTargets(
    await originalArchive.getFile('word/_rels/document.xml.rels'),
  );
  const revisedRelationshipTargets = relationshipTargets(
    await revisedArchive.getFile('word/_rels/document.xml.rels'),
  );
  const originalDocument = parseXml(originalDocumentXml);
  const revisedDocument = parseXml(revisedDocumentXml);
  const storage = alignBodyTextBoxStorage(
    originalDocument,
    revisedDocument,
    originalRelationshipTargets,
    revisedRelationshipTargets,
  );
  const originalTextBoxes = Array.from(
    originalDocument.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
  );
  const revisedTextBoxes = Array.from(
    revisedDocument.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
  );
  const visualOrdinals = visualTextBoxOrdinals(revisedDocument);

  const originalVisualOrdinals = originalBoxLocations(originalDocument);
  // Pair boxes by anchor identity, not by position (#1031). A box with no
  // counterpart stays whole in the outer comparison, which tracks its anchor
  // run; `markTrackedTextBoxLifecycles` then marks its story.
  const rawIndexOf = (copies: Element[]): Map<Element, number> =>
    new Map(copies.map((copy, rawIndex) => [copy, rawIndex]));
  const originalRawIndex = rawIndexOf(originalTextBoxes);
  const revisedRawIndex = rawIndexOf(revisedTextBoxes);
  const originalCandidates = textBoxPairingCandidates(
    textBoxGroups(originalDocument),
    originalRawIndex,
  );
  const revisedCandidates = textBoxPairingCandidates(
    textBoxGroups(revisedDocument),
    revisedRawIndex,
  );
  const identityPairing = pairTextBoxCandidates(originalCandidates, revisedCandidates);
  // A box still stored differently after `alignBodyTextBoxStorage` keeps its
  // native redline: the outer comparison tracks it as replaced (#1383).
  const pairing = {
    ...identityPairing,
    pairs: identityPairing.pairs.filter(([originalIndex, revisedIndex]) =>
      originalCandidates[originalIndex]!.storage === revisedCandidates[revisedIndex]!.storage),
  };
  if (pairing.ambiguousStorage) {
    throw new UnsupportedTextBoxRevisionError([{
      index: Math.min(
        pairing.ambiguousStorage.original,
        pairing.ambiguousStorage.revised,
      ),
      partPath: 'word/document.xml',
      reason: DIVERGENT_STORAGE_SHAPE_REASON,
    }]);
  }
  const pairedCopies: Array<[original: Element, revised: Element]> = [];
  for (const [originalIndex, revisedIndex] of pairing.pairs) {
    const originalCandidate = originalCandidates[originalIndex]!;
    const revisedCandidate = revisedCandidates[revisedIndex]!;
    for (const [offset, originalCopy] of originalCandidate.copies.entries()) {
      pairedCopies.push([originalCopy, revisedCandidate.copies[offset]!]);
    }
  }
  const unpairedTextBoxes =
    pairedCopies.length !== originalTextBoxes.length ||
    pairedCopies.length !== revisedTextBoxes.length;
  // A box with no counterpart is tracked whole, but its story must still be
  // inside the supported subset: a note reference in it would be carried
  // into the redline without its own lifecycle. A comment anchor stays in
  // the outer comparison, whose comment merge binds it (#1385). Pictures,
  // objects and nested boxes are marked with the box (#1380).
  const sides = [
    {
      side: 'original' as const,
      candidates: originalCandidates,
      paired: new Set(pairing.pairs.map(([original]) => original)),
      rawIndex: originalRawIndex,
      ordinals: visualTextBoxOrdinals(originalDocument),
    },
    {
      side: 'revised' as const,
      candidates: revisedCandidates,
      paired: new Set(pairing.pairs.map(([, revised]) => revised)),
      rawIndex: revisedRawIndex,
      ordinals: visualOrdinals,
    },
  ];
  for (const { side, candidates, paired, rawIndex, ordinals } of sides) {
    for (const [candidateIndex, candidate] of candidates.entries()) {
      if (paired.has(candidateIndex)) continue;
      for (const copy of candidate.copies) {
        const reason = unsupportedStoryReason(copy, { allowNestedTextBoxes: true, allowCommentReferences: true });
        if (!reason) continue;
        const index = rawIndex.get(copy)!;
        const paragraphId = textBoxParagraphId(copy);
        throw new UnsupportedTextBoxRevisionError([{
          index: ordinals[index] ?? index,
          partPath: 'word/document.xml',
          reason: `${side === 'original' ? 'deleted' : 'inserted'} text box: ${reason}`,
          ...(side === 'original'
            ? { originalParagraphId: paragraphId }
            : { revisedParagraphId: paragraphId }),
        }]);
      }
    }
  }

  const changedCopies: Array<{ originalIndex: number; revisedIndex: number }> = [];
  const shapeChanges: Array<{
    originalIndex: number;
    revisedIndex: number;
    change: DrawingShapeChange;
  }> = [];
  for (const [originalTextBox, revisedTextBox] of pairedCopies) {
    const index = revisedRawIndex.get(revisedTextBox)!;
    const shapeChange = drawingShapeChange(originalTextBox, revisedTextBox);
    if (shapeChange) {
      shapeChanges.push({
        originalIndex: originalRawIndex.get(originalTextBox)!,
        revisedIndex: index,
        change: shapeChange,
      });
    }
    const originalRelationshipClosure = relationshipClosureFingerprint(
      originalTextBox,
      originalRelationshipTargets,
    );
    const revisedRelationshipClosure = relationshipClosureFingerprint(
      revisedTextBox,
      revisedRelationshipTargets,
    );
    // Identical markup is an unchanged box only when every relationship id
    // in it still means the same thing: a hyperlink retargeted under its old
    // id is a change too (#1381).
    if (
      canonicalNode(originalTextBox) === canonicalNode(revisedTextBox) &&
      originalRelationshipClosure === revisedRelationshipClosure
    ) {
      continue;
    }
    // A closure that differs is compared like any other story change: the
    // story comparison tracks the old and the new reference, and the splice
    // imports what the owner lacks (#1381). A reference that resolves to
    // nothing cannot be rebound at all.
    const reason =
      unsupportedStoryReason(originalTextBox, { allowNestedTextBoxes: true, allowCommentReferences: true }) ??
      unsupportedStoryReason(revisedTextBox, { allowNestedTextBoxes: true, allowCommentReferences: true }) ??
      (originalRelationshipClosure === undefined ||
      revisedRelationshipClosure === undefined
        ? 'the text-box relationship closure could not be resolved'
        : undefined) ??
      scaffoldPairingReason(
        originalTextBox,
        revisedTextBox,
        'the containing VML shape scaffold could not be paired',
      );
    if (reason) {
      throw new UnsupportedTextBoxRevisionError([{
        index: visualOrdinals[index] ?? index,
        partPath: 'word/document.xml',
        reason,
        originalParagraphId: textBoxParagraphId(originalTextBox),
        revisedParagraphId: textBoxParagraphId(revisedTextBox),
      }]);
    }
    changedCopies.push({
      originalIndex: originalRawIndex.get(originalTextBox)!,
      revisedIndex: index,
    });
  }

  // A box whose text and drawing both changed has its text tracked inside
  // the box and carries the revised drawing, listed in `unrepresentedChanges`
  // (#1382): the original side takes the revised drawing around its own
  // story, so the outer comparison sees one unchanged anchor and the story
  // comparison tracks the text. Every stored copy of the box is aligned, or
  // none is: a copy left behind would make the outer comparison replace the
  // whole box, and the note would describe a shape the redline does track.
  // A drawing whose text did not change stays in the outer comparison, which
  // tracks it as a replaced atomic leaf; so does a box whose drawing cannot
  // move across: a drawing that draws more than the box (a VML or DrawingML
  // group or canvas, or another shape beside it, whose geometry the note
  // would not name), or a relationship id that resolves elsewhere in the
  // original document.
  const changedVisualBoxes = new Set(
    changedCopies.map(({ revisedIndex }) => visualOrdinals[revisedIndex] ?? revisedIndex),
  );
  const shapeChangesByBox = new Map<number, typeof shapeChanges>();
  for (const shapeChange of shapeChanges) {
    const visualIndex = visualOrdinals[shapeChange.revisedIndex] ?? shapeChange.revisedIndex;
    if (!changedVisualBoxes.has(visualIndex)) continue;
    const box = shapeChangesByBox.get(visualIndex);
    if (box) box.push(shapeChange);
    else shapeChangesByBox.set(visualIndex, [shapeChange]);
  }
  const alignedShapeCopies = new Map<number, number>();
  const drawingChanges: UnrepresentedChange[] = [];
  const renderedCopies = new Set(textBoxGroups(revisedDocument).map((group) => group.selected));
  for (const [visualIndex, copies] of shapeChangesByBox) {
    const movable = copies.every(({ originalIndex, revisedIndex, change }) =>
      ownTextBoxes(change.originalContainer).length === 1 &&
      ownTextBoxes(change.revisedContainer).length === 1 &&
      isSoleDrawingShape(originalTextBoxes[originalIndex]!, change.originalContainer) &&
      isSoleDrawingShape(revisedTextBoxes[revisedIndex]!, change.revisedContainer) &&
      shapeTemplatesAgree(change.originalContainer, change.revisedContainer) &&
      drawingRelationshipsAgree(
        change.revisedContainer,
        originalRelationshipTargets,
        revisedRelationshipTargets,
      ));
    if (!movable) continue;
    for (const { originalIndex, revisedIndex } of copies) {
      alignedShapeCopies.set(revisedIndex, originalIndex);
    }
    if (!copies.some(({ change }) => change.visible)) continue;
    const shown = copies.find(({ revisedIndex }) =>
      renderedCopies.has(revisedTextBoxes[revisedIndex]!)) ?? copies[0]!;
    const name = copies.map(({ change }) => change.name).find((candidate) => candidate !== undefined);
    drawingChanges.push({
      scope: 'drawing',
      kind: 'changed',
      sectionIndex: sectionIndexOf(shown.change.revisedContainer),
      drawing: {
        story: 'body',
        partPath: 'word/document.xml',
        index: visualIndex,
        element: shown.change.element,
        ...(name !== undefined ? { name } : {}),
      },
    });
  }
  drawingChanges.sort((left, right) => left.drawing!.index - right.drawing!.index);
  /**
   * Put the revised drawing around `originalIndex`'s current story. The
   * replaced container's boxes are replaced too, so every raw position is
   * rebound to the copy now in the document.
   */
  const alignShape = (originalIndex: number, revisedIndex: number): void => {
    const originalContainer = drawingContainer(originalTextBoxes[originalIndex]!);
    const revisedContainer = drawingContainer(revisedTextBoxes[revisedIndex]!);
    if (!originalContainer || !revisedContainer) return;
    const aligned = originalStoriesInRevisedDrawing(originalContainer, revisedContainer);
    if (!aligned) return;
    const before = Array.from(originalContainer.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'));
    const after = Array.from(aligned.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'));
    originalContainer.parentNode!.replaceChild(aligned, originalContainer);
    for (const [offset, textBox] of before.entries()) {
      const rawIndex = originalTextBoxes.indexOf(textBox);
      if (rawIndex >= 0 && after[offset]) originalTextBoxes[rawIndex] = after[offset]!;
    }
  };

  // Stories are cut innermost first (#1380). A changed box nested in another
  // changed box is replaced by its placeholder before the enclosing box's
  // story is taken, so the enclosing story carries one unchanged placeholder
  // leaf and the nested box's text is compared, with its own revisions, in a
  // story of its own. Raw positions are document order, which visits an
  // enclosing box before the boxes inside it, so descending raw position is
  // innermost first. Splicing runs outermost first: the nested placeholder
  // only exists in the output once the enclosing story is in place. A
  // drawing moved across (#1382) moves at its own position in that order, so
  // an enclosing story is cut with its nested drawings already aligned.
  const bodyStories: TextBoxStoryInput[] = [];
  const changedRevisedIndexes = new Set(changedCopies.map(({ revisedIndex }) => revisedIndex));
  const innermostFirst = [
    ...changedCopies,
    ...[...alignedShapeCopies]
      .filter(([revisedIndex]) => !changedRevisedIndexes.has(revisedIndex))
      .map(([revisedIndex, originalIndex]) => ({ originalIndex, revisedIndex })),
  ].sort((left, right) => right.revisedIndex - left.revisedIndex);
  for (const { originalIndex, revisedIndex: index } of innermostFirst) {
    if (!changedRevisedIndexes.has(index)) {
      alignShape(originalIndex, index);
      continue;
    }
    const storyOriginalArchive = await originalArchive.clone();
    const storyRevisedArchive = await revisedArchive.clone();
    storyOriginalArchive.setDocumentXml(
      storyDocumentXmlFromTextBox(
        originalDocumentXml,
        originalTextBoxes[originalIndex]!,
      ),
    );
    storyRevisedArchive.setDocumentXml(
      storyDocumentXmlFromTextBox(revisedDocumentXml, revisedTextBoxes[index]!),
    );
    bodyStories.unshift({
      index,
      visualIndex: visualOrdinals[index] ?? index,
      originalVisualIndex: originalVisualOrdinals[originalIndex],
      partPath: 'word/document.xml',
      container: 'textBox',
      original: await storyOriginalArchive.save(),
      revised: await storyRevisedArchive.save(),
    });
    // Both sides carry the revised raw index, so the outer comparison sees
    // one unchanged placeholder and the splice finds it by that token.
    createPlaceholder(originalTextBoxes[originalIndex]!, index);
    createPlaceholder(revisedTextBoxes[index]!, index);
    if (alignedShapeCopies.has(index)) alignShape(originalIndex, index);
  }
  const stories: TextBoxStoryInput[] = [...ancillary.stories, ...bodyStories];
  const allDrawingChanges = [
    ...ancillary.drawingChanges,
    ...[...storage.drawingChanges, ...drawingChanges]
      .sort((left, right) => left.drawing!.index - right.drawing!.index),
  ];

  if (
    stories.length === 0 &&
    !ancillary.validateProjection &&
    !unpairedTextBoxes &&
    allDrawingChanges.length === 0 &&
    !storage.aligned &&
    ancillary.drawingAccountedPartPaths.length === 0
  ) {
    return undefined;
  }

  let ancillaryProjectionOriginal: Buffer | undefined;
  if (ancillary.drawingAlignedOriginalParts.size > 0) {
    const projectionArchive = await originalArchive.clone();
    for (const [partPath, xml] of ancillary.drawingAlignedOriginalParts) {
      projectionArchive.setFile(partPath, xml);
    }
    ancillaryProjectionOriginal = await projectionArchive.save();
  }
  let drawingAccountedOriginal: Buffer | undefined;
  if (ancillary.drawingAccountedOriginalParts.size > 0) {
    const accountedArchive = await originalArchive.clone();
    for (const [partPath, xml] of ancillary.drawingAccountedOriginalParts) {
      accountedArchive.setFile(partPath, xml);
    }
    drawingAccountedOriginal = await accountedArchive.save();
  }

  const outerOriginalArchive = await originalArchive.clone();
  const outerRevisedArchive = await revisedArchive.clone();
  outerOriginalArchive.setDocumentXml(serializer.serializeToString(originalDocument));
  outerRevisedArchive.setDocumentXml(serializer.serializeToString(revisedDocument));

  return {
    outerOriginal: await outerOriginalArchive.save(),
    outerRevised: await outerRevisedArchive.save(),
    originalDocumentXml: storage.originalDocumentXml ?? originalDocumentXml,
    revisedDocumentXml,
    stories,
    validateAncillaryProjection: ancillary.validateProjection,
    hasAncillaryTextBoxStories: ancillary.hasTextBoxStories,
    hasUnpairedTextBoxes: unpairedTextBoxes,
    lifecycleAncillaryPartPaths: ancillary.lifecyclePartPaths,
    ...(ancillary.sectionAlignedFallbackApplied ? { exactAncillaryProjectionRequired: true } : {}),
    representedAncillaryChanges: ancillary.representedChanges,
    drawingChanges: allDrawingChanges,
    drawingAccountedPartPaths: ancillary.drawingAccountedPartPaths,
    ...(ancillaryProjectionOriginal ? { ancillaryProjectionOriginal } : {}),
    ...(drawingAccountedOriginal ? { drawingAccountedOriginal } : {}),
  };
}

/**
 * Splice independently compared text-box stories into the preserved outer
 * document scaffold.
 */
export async function assembleTextBoxStoryComparison(
  outerCompared: Buffer,
  storyResults: ReadonlyArray<{
    index: number;
    visualIndex: number;
    partPath: string;
    container: 'textBox' | 'ancillaryPart';
    document: Buffer;
    /** The story's original and revised sides, for a tracked placeholder. */
    original?: Buffer;
    revised?: Buffer;
    /** The token a header/footer box story is found by (#1384). */
    placeholder?: string;
  }>,
): Promise<Buffer> {
  const outerArchive = await DocxArchive.load(outerCompared);
  const outerDocument = parseXml(await outerArchive.getDocumentXml());

  for (const storyResult of storyResults) {
    let targetDocument = outerDocument;
    if (storyResult.partPath !== 'word/document.xml') {
      const targetXml = await outerArchive.getFile(storyResult.partPath);
      if (targetXml === null) {
        throw new UnsupportedTextBoxRevisionError([{
          index: storyResult.visualIndex,
          partPath: storyResult.partPath,
          reason: 'the selected output story part is missing',
        }]);
      }
      targetDocument = parseXml(targetXml);
    }
    const storyArchive = await DocxArchive.load(storyResult.document);
    const storyDocument = parseXml(await storyArchive.getDocumentXml());
    const storyBody = storyDocument
      .getElementsByTagNameNS(OOXML.W_NS, 'body')
      .item(0);
    if (!storyBody) {
      throw new Error(`Compared nested story ${storyResult.index} has no w:body`);
    }
    await remapComparedStoryRelationshipIds(
      storyArchive,
      outerArchive,
      storyResult.partPath,
      storyBody,
      storyResult.visualIndex,
    );
    if (storyResult.container === 'ancillaryPart') {
      const target = targetDocument.documentElement;
      while (target.firstChild) target.removeChild(target.firstChild);
      for (const child of directChildElements(storyBody)) {
        if (
          child.namespaceURI === OOXML.W_NS &&
          child.localName === 'sectPr'
        ) {
          continue;
        }
        target.appendChild(targetDocument.importNode(child, true));
      }
      outerArchive.setFile(
        storyResult.partPath,
        serializer.serializeToString(targetDocument),
      );
      continue;
    }
    if (storyResult.partPath === 'word/document.xml') {
      await spliceBodyTextBoxStory(targetDocument, outerArchive, storyResult, storyBody);
      continue;
    }
    // A header/footer compared whole around an inserted or deleted box holds
    // its paired boxes as placeholders, found by token like body boxes (#1384).
    if (storyResult.placeholder !== undefined) {
      await spliceBodyTextBoxStory(targetDocument, outerArchive, storyResult, storyBody);
      outerArchive.setFile(
        storyResult.partPath,
        serializer.serializeToString(targetDocument),
      );
      continue;
    }
    const target = targetDocument
      .getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')
      .item(storyResult.index);
    if (!target) {
      throw new UnsupportedTextBoxRevisionError([{
        index: storyResult.visualIndex,
        partPath: storyResult.partPath,
        reason: 'the outer comparison changed text-box story topology',
      }]);
    }
    while (target.firstChild) target.removeChild(target.firstChild);
    for (const child of directChildElements(storyBody)) {
      if (
        child.namespaceURI === OOXML.W_NS &&
        child.localName === 'sectPr'
      ) {
        continue;
      }
      target.appendChild(targetDocument.importNode(child, true));
    }
    if (storyResult.partPath !== 'word/document.xml') {
      outerArchive.setFile(
        storyResult.partPath,
        serializer.serializeToString(targetDocument),
      );
    }
  }

  outerArchive.setDocumentXml(serializer.serializeToString(outerDocument));
  return outerArchive.save();
}

/**
 * The run-level revision wrapper around a text box's anchor in the compared
 * body, or `undefined` when the anchor is unchanged.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 */
function anchorRevisionWrapper(
  textBox: Element,
  { withinStory = false }: { withinStory?: boolean } = {},
): 'ins' | 'del' | 'moveFrom' | 'moveTo' | undefined {
  for (let node = textBox.parentNode; node?.nodeType === 1; node = node.parentNode) {
    const element = node as Element;
    if (element.namespaceURI !== OOXML.W_NS) continue;
    // `withinStory` stops at the enclosing text box: only a wrapper in the
    // story that holds this box's anchor belongs to this box.
    if (withinStory && element.localName === 'txbxContent') return undefined;
    if (
      element.localName === 'ins' ||
      element.localName === 'del' ||
      element.localName === 'moveFrom' ||
      element.localName === 'moveTo'
    ) {
      return element.localName;
    }
  }
  return undefined;
}

/**
 * One side's story body, with its relationship ids rebound to the compared
 * package. The side story carries its own document's ids, which the compared
 * package (built on the revised relationships) may number differently.
 */
async function reboundSideStoryBody(
  side: Buffer,
  outerArchive: DocxArchive,
  visualIndex: number,
  partPath: string,
): Promise<Element> {
  const archive = await DocxArchive.load(side);
  const body = parseXml(await archive.getDocumentXml())
    .getElementsByTagNameNS(OOXML.W_NS, 'body')
    .item(0);
  if (!body) throw new Error('A text-box story document has no w:body');
  await remapComparedStoryRelationshipIds(
    archive,
    outerArchive,
    partPath,
    body,
    visualIndex,
  );
  return body;
}

function replaceStoryContent(target: Element, storyBody: Element): void {
  while (target.firstChild) target.removeChild(target.firstChild);
  for (const child of directChildElements(storyBody)) {
    if (child.namespaceURI === OOXML.W_NS && child.localName === 'sectPr') continue;
    target.appendChild(target.ownerDocument!.importNode(child, true));
  }
}

/**
 * Splice one compared text-box story back into the outer comparison, or
 * into a header/footer part compared whole around an inserted or deleted
 * box (#1384).
 *
 * The story is found by its placeholder token, not by raw position: once
 * unpaired boxes stay in the outer comparison, the compared body holds the
 * deleted and the inserted boxes together and raw positions no longer match
 * either input (#1031). The outer comparison normally keeps the placeholder
 * once, unchanged, and the compared story goes there. When it instead
 * tracked the anchor as deleted and reinserted (a rewritten anchor
 * paragraph), each tracked copy receives that side's whole story, which
 * `markTrackedTextBoxLifecycles` then marks as deleted or inserted; a moved
 * anchor's two copies receive their sides unmarked.
 */
async function spliceBodyTextBoxStory(
  targetDocument: Document,
  outerArchive: DocxArchive,
  storyResult: {
    index: number;
    visualIndex: number;
    partPath: string;
    original?: Buffer;
    revised?: Buffer;
    placeholder?: string;
  },
  comparedStoryBody: Element,
): Promise<void> {
  const token = storyResult.placeholder ?? placeholderToken(storyResult.index);
  // A box whose only text is a nested placeholder reads as the token too, so
  // a placeholder is a box with the token and no box inside it (#1380).
  const occurrences = Array.from(
    targetDocument.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
  ).filter((textBox) =>
    (textBox.textContent ?? '') === token &&
    textBox.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent').length === 0);
  const kept = occurrences.filter((textBox) => anchorRevisionWrapper(textBox) === undefined);
  const tracked = occurrences.filter((textBox) => anchorRevisionWrapper(textBox) !== undefined);
  const sideBody = async (side: Buffer | undefined): Promise<Element | undefined> =>
    side
      ? reboundSideStoryBody(side, outerArchive, storyResult.visualIndex, storyResult.partPath)
      : undefined;
  const trackedBodies = new Map<Element, Element | undefined>();
  for (const textBox of tracked) {
    trackedBodies.set(
      textBox,
      await sideBody(
        ['ins', 'moveTo'].includes(anchorRevisionWrapper(textBox)!)
          ? storyResult.revised
          : storyResult.original,
      ),
    );
  }
  if (
    kept.length > 1 ||
    occurrences.length === 0 ||
    [...trackedBodies.values()].some((body) => body === undefined)
  ) {
    throw new UnsupportedTextBoxRevisionError([{
      index: storyResult.visualIndex,
      partPath: storyResult.partPath,
      reason: 'the outer comparison changed text-box story topology',
    }]);
  }
  for (const textBox of kept) replaceStoryContent(textBox, comparedStoryBody);
  for (const [textBox, body] of trackedBodies) replaceStoryContent(textBox, body!);
}

/**
 * Mark the story of every body text box whose anchor the outer comparison
 * tracked as inserted or deleted, and of every such box in a header/footer
 * part listed in `ancillaryPartPaths` (#1384).
 *
 * A box with no counterpart in the other document stays whole in the outer
 * comparison, which wraps its anchor run in `w:ins` or `w:del`. Its story is a
 * separate story, so the anchor revision does not reach its paragraphs: each
 * story paragraph receives a paragraph-mark revision and each text run a
 * run-level revision of the same kind, the way Word tracks a text box typed
 * or deleted with change tracking on. Accepting or rejecting the anchor then
 * agrees with accepting or rejecting the story. Every stored copy of an
 * `mc:AlternateContent` twin is marked; the count reports visual boxes'
 * paragraphs once.
 *
 * @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/1031
 */
export async function markTrackedTextBoxLifecycles(
  compared: Buffer,
  author: string,
  date: Date | null,
  minimumRevisionId = 0,
  ancillaryPartPaths: readonly string[] = [],
): Promise<{ document: Buffer; insertedParagraphs: number; deletedParagraphs: number }> {
  const archive = await DocxArchive.load(compared);
  // A moved anchor carries the same story on both sides of the move, so
  // its story is not an insertion or a deletion and stays unmarked. A
  // nested box is marked when its own anchor, inside the enclosing story,
  // is tracked (#1380); a nested box inside a tracked enclosing box is
  // marked with that box's paragraphs instead.
  const trackedBoxesOf = (document: Document): Element[] => Array.from(
    document.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
  ).filter((textBox) => {
    const wrapper = anchorRevisionWrapper(textBox, { withinStory: true });
    return wrapper === 'ins' || wrapper === 'del';
  });
  // The body, and each header/footer part compared whole around an inserted
  // or deleted box (#1384).
  const stories: Array<{ path: string; document: Document; trackedBoxes: Element[] }> = [];
  for (const path of ['word/document.xml', ...ancillaryPartPaths]) {
    const xml = path === 'word/document.xml'
      ? await archive.getDocumentXml()
      : await archive.getFile(path);
    if (xml === null) continue;
    const document = parseXml(xml);
    const trackedBoxes = trackedBoxesOf(document);
    if (trackedBoxes.length > 0) stories.push({ path, document, trackedBoxes });
  }
  if (stories.length === 0) {
    return { document: compared, insertedParagraphs: 0, deletedParagraphs: 0 };
  }
  const preservedRoots: Element[] = [];
  const marked = new Set(stories.map(({ path }) => path));
  for (const path of archive.listFiles()) {
    if (!holdsAnnotationIds(path) || marked.has(path)) continue;
    const xml = await archive.getFile(path);
    if (!xml) continue;
    try {
      preservedRoots.push(parseXml(xml).documentElement);
    } catch {
      // Non-WordprocessingML extension parts are irrelevant to revision IDs.
    }
  }
  const pass = createRevisionMarkingPass(author, date, [
    ...stories.map(({ document }) => document.documentElement),
    ...preservedRoots,
  ], minimumRevisionId);
  let insertedParagraphs = 0;
  let deletedParagraphs = 0;
  for (const { path, document, trackedBoxes } of stories) {
    const rendered = new Set(textBoxGroups(document).map((group) => group.selected));
    for (const textBox of trackedBoxes) {
      const markerTag = anchorRevisionWrapper(textBox) === 'ins' ? 'w:ins' : 'w:del';
      const paragraphs = Array.from(textBox.getElementsByTagNameNS(OOXML.W_NS, 'p'));
      for (const paragraph of paragraphs) {
        markLifecycleParagraph(paragraph, markerTag, pass);
      }
      if (!rendered.has(textBox)) continue;
      if (markerTag === 'w:ins') insertedParagraphs += paragraphs.length;
      else deletedParagraphs += paragraphs.length;
    }
    const xml = serializer.serializeToString(document);
    if (path === 'word/document.xml') archive.setDocumentXml(xml);
    else archive.setFile(path, xml);
  }
  return { document: await archive.save(), insertedParagraphs, deletedParagraphs };
}

const REVISION_WRAPPER_NAMES = REVISION_WRAPPER_ELEMENT_NAME_SET;

function hasAncestorBelow(element: Element, stopAt: Element, localName: string): boolean {
  for (let current = element.parentElement; current && current !== stopAt; current = current.parentElement) {
    if (current.namespaceURI === OOXML.W_NS && current.localName === localName) return true;
  }
  return false;
}

function hasRevisionWrapperAncestor(element: Element, stopAt: Element): boolean {
  for (let current = element.parentElement; current && current !== stopAt; current = current.parentElement) {
    if (current.namespaceURI === OOXML.W_NS && REVISION_WRAPPER_NAMES.has(current.localName)) {
      return true;
    }
  }
  return false;
}

/**
 * Mark one paragraph of a story whose whole lifecycle is an insertion or a
 * deletion: a paragraph-mark revision, plus a run-level wrapper on every run
 * that does not belong to a nested text box and is not already inside a
 * revision wrapper. A drawing or VML carrier run is wrapped too, as Word
 * tracks a shape inserted or deleted with its anchor run: the story's part can
 * stay selected after Accept All (a removed section's reference carried onto
 * the next section, #1144; a slot lifecycle, #1394), and an unwrapped carrier
 * would still draw the emptied shape's outline and fill there.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 */
function markLifecycleParagraph(
  paragraph: Element,
  markerTag: 'w:ins' | 'w:del',
  pass: RevisionMarkingPass,
): void {
  addParagraphMarkRevisionMarker(paragraph, markerTag, pass);
  // A simple field is paragraph content, which a run revision cannot hold,
  // and a reader shows its result whether or not the field caches one (a
  // footer's bare `<w:fldSimple w:instr="PAGE"/>` shows the page number).
  // Wrapping only the runs inside it would leave the field live on the side
  // without the story, so it is tracked in its complex form instead (#1663).
  // Innermost first, so an outer field's result already holds complex fields.
  for (const field of Array.from(paragraph.getElementsByTagNameNS(OOXML.W_NS, 'fldSimple')).reverse()) {
    if (hasAncestorBelow(field, paragraph, 'txbxContent') || hasRevisionWrapperAncestor(field, paragraph)) continue;
    replaceSimpleFieldWithComplexForm(field);
  }
  for (const run of Array.from(
    paragraph.getElementsByTagNameNS(OOXML.W_NS, 'r'),
  ).filter(
    (element) =>
      // Runs of nested text-box paragraphs belong to those paragraphs.
      !hasAncestorBelow(element, paragraph, 'txbxContent') &&
      !hasRevisionWrapperAncestor(element, paragraph),
  )) {
    wrapRunWithTrackChange({
      run,
      tagName: markerTag,
      pass,
      convertTextToDelText: markerTag === 'w:del',
    });
  }
}

/**
 * Mark every paragraph boundary in a relationship-selected story owned by an
 * inserted section. Paragraph-mark revisions make empty paragraphs and
 * drawing/text-box carrier paragraphs visible without wrapping an unchanged
 * VML/DrawingML object in a run-level revision.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @see https://github.com/UseJunior/safe-docx/issues/648
 */
export async function markInsertedAncillaryStoryParagraphs(
  storyDocument: Buffer,
  preservedPackage: Buffer,
  author: string,
  date: Date | null,
  minimumRevisionId = 0,
  options: LifecycleMarkingOptions = {},
): Promise<{ document: Buffer; markedParagraphs: number; markedRows: number; displacedParagraphs: number; displacedRows: number }> {
  return markLifecycleAncillaryStoryParagraphs(
    storyDocument,
    preservedPackage,
    author,
    date,
    minimumRevisionId,
    'w:ins',
    options,
  );
}

/**
 * Mark every paragraph boundary in a relationship-selected story whose
 * selecting section slot was removed, so the story's text is a tracked
 * deletion (`w:del` paragraph marks, `w:delText` runs) rather than plain
 * content that survives accept-all. VML/DrawingML carrier runs are left
 * unwrapped, as on the insertion side.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/754
 */
export async function markDeletedAncillaryStoryParagraphs(
  storyDocument: Buffer,
  preservedPackage: Buffer,
  author: string,
  date: Date | null,
  minimumRevisionId = 0,
  options: LifecycleMarkingOptions = {},
): Promise<{ document: Buffer; markedParagraphs: number; markedRows: number; displacedParagraphs: number; displacedRows: number }> {
  return markLifecycleAncillaryStoryParagraphs(
    storyDocument,
    preservedPackage,
    author,
    date,
    minimumRevisionId,
    'w:del',
    options,
  );
}

export interface LifecycleMarkingOptions {
  /**
   * `wp:docPr` ids already given to displaced-story copies in this
   * comparison. Every story is marked against the same outer package, so
   * the copies of one story cannot see another's; allocated ids are added
   * here (#1500).
   */
  allocatedDrawingIds?: Set<number>;
  /**
   * VML `o:spid` numbers (`_x0000_s<n>`) already given to displaced-story
   * copies in this comparison, shared for the same reason (#1594).
   */
  allocatedShapeIds?: Set<number>;
  /**
   * The story's part stays selected on the side without the story (a slot
   * lifecycle, #1394), so its last paragraph, which neither Accept All nor
   * Reject All removes, must read as the blank story there: its paragraph
   * properties are tracked with a `w:pPrChange` against none.
   */
  blankFinalParagraph?: boolean;
  /**
   * The story the side without this story shows where the projection carries
   * this story's part (`displacedLifecycleStoryXml`), already projected to
   * that side. Its content is tracked the opposite way inside this story:
   * inserted after a deleted story's content, deleted ahead of an inserted
   * story's content (#1454).
   */
  displacedStoryXml?: string;
}

/**
 * The story's last paragraph: the last block-level paragraph, looking through
 * a block content control or custom XML element the story ends in (Word's
 * page-number footer is a `w:docPartObj` control around its only paragraph),
 * or `undefined` when the story ends in a table.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
 * @see https://github.com/UseJunior/safe-docx/issues/1474
 */
function finalStoryParagraph(container: Element): Element | undefined {
  const blocks = directChildElements(container).filter((element) =>
    element.namespaceURI === OOXML.W_NS && ['p', 'tbl', 'sdt', 'customXml'].includes(element.localName));
  const last = blocks.at(-1);
  if (!last || last.localName === 'tbl') return undefined;
  if (last.localName === 'p') return last;
  const content = last.localName === 'sdt'
    ? directChildElements(last).find((element) => element.namespaceURI === OOXML.W_NS && element.localName === 'sdtContent')
    : last;
  return content ? finalStoryParagraph(content) : undefined;
}

/**
 * Track the last paragraph's properties against an empty set, so the side
 * without the story keeps a plain empty paragraph: for an insertion the
 * prior properties are empty, for a deletion the current ones are.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 */
function trackFinalParagraphPropertiesAgainstBlank(
  body: Element,
  markerTag: 'w:ins' | 'w:del',
  pass: RevisionMarkingPass,
): void {
  const paragraph = finalStoryParagraph(body);
  if (!paragraph) return;
  const properties = directChildElements(paragraph).find(
    (element) => element.namespaceURI === OOXML.W_NS && element.localName === 'pPr',
  );
  if (!properties) return;
  const document = body.ownerDocument!;
  const isW = (element: Element, ...names: string[]): boolean =>
    element.namespaceURI === OOXML.W_NS && names.includes(element.localName);
  // Moves `formatting` into a `<changeName><priorName/></changeName>` record
  // appended to `container`: for a deletion the current state is blank, for
  // an insertion the prior state is. A record the story already carries keeps
  // its own history on the side that has the story: an insertion's prior
  // state becomes blank, a deletion's current state does.
  const track = (container: Element, formatting: Element[], changeName: string, priorName: string): void => {
    const existing = directChildElements(container).find((element) => isW(element, changeName));
    if (existing) {
      if (markerTag === 'w:del') {
        for (const element of formatting) container.removeChild(element);
        return;
      }
      const prior = directChildElements(existing).find((element) => isW(element, priorName));
      if (prior) {
        while (prior.firstChild) prior.removeChild(prior.firstChild);
      } else {
        existing.appendChild(document.createElementNS(OOXML.W_NS, `w:${priorName}`));
      }
      return;
    }
    if (formatting.length === 0) return;
    if (changeName === 'rPrChange') {
      // The record's snapshot holds copies of the formatting, which is moved
      // out of the mark into `prior` first, as below.
      const prior = document.createElementNS(OOXML.W_NS, 'w:rPr');
      if (markerTag === 'w:del') {
        for (const element of formatting) prior.appendChild(element);
      }
      container.appendChild(buildRPrChangeElement(prior, pass.context));
      return;
    }
    // The only other record is the paragraph properties' w:pPrChange.
    const change = createPropertyChangeRecord(document, 'pPrChange', pass.context);
    const prior = document.createElementNS(OOXML.W_NS, `w:${priorName}`);
    if (markerTag === 'w:del') {
      for (const element of formatting) prior.appendChild(element);
    }
    change.appendChild(prior);
    container.appendChild(change);
  };
  // The paragraph mark's character formatting sets an empty line's height
  // too (CT_ParaRPr: revision markers first, w:rPrChange last).
  const markProperties = directChildElements(properties).find((element) => isW(element, 'rPr'));
  if (markProperties) {
    track(
      markProperties,
      directChildElements(markProperties).filter(
        (element) => !isW(element, 'ins', 'del', 'moveFrom', 'moveTo', 'rPrChange'),
      ),
      'rPrChange',
      'rPr',
    );
  }
  // CT_PPrBase: everything but the paragraph mark's w:rPr, w:sectPr and a
  // w:pPrChange.
  track(
    properties,
    directChildElements(properties).filter((element) => !isW(element, 'rPr', 'sectPr', 'pPrChange')),
    'pPrChange',
    'pPr',
  );
}

/**
 * Track a lifecycle story's table row as inserted or deleted, so its borders
 * and shading go with the row instead of surviving as an empty table on the
 * side without the story. `w:ins` / `w:del` follow the `CT_TrPrBase`
 * properties and precede `w:trPrChange`; a row already carrying a pending
 * marker of the same kind keeps it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @see https://github.com/UseJunior/safe-docx/issues/1454
 */
function markLifecycleRow(
  row: Element,
  markerTag: 'w:ins' | 'w:del',
  pass: RevisionMarkingPass,
): boolean {
  const document = row.ownerDocument!;
  const isW = (element: Element, ...names: string[]): boolean =>
    element.namespaceURI === OOXML.W_NS && names.includes(element.localName);
  const kind = markerTag === 'w:ins' ? 'ins' : 'del';
  let properties = directChildElements(row).find((element) => isW(element, 'trPr'));
  if (!properties) {
    properties = document.createElementNS(OOXML.W_NS, 'w:trPr');
    // CT_Row: w:tblPrEx, then w:trPr, then the cells.
    const after = directChildElements(row).find((element) => !isW(element, 'tblPrEx'));
    row.insertBefore(properties, after ?? null);
  }
  if (directChildElements(properties).some((element) => isW(element, kind))) return false;
  const marker = createRevisionContainer(document, kind, pass.context);
  const boundary = directChildElements(properties).find((element) =>
    kind === 'ins' ? isW(element, 'del', 'trPrChange') : isW(element, 'trPrChange'));
  properties.insertBefore(marker, boundary ?? null);
  return true;
}

/** Elements a displaced story copy must not duplicate into another part. */
const UNCOPYABLE_DISPLACED_CONTENT = new Set([
  'object',
  'commentRangeStart', 'commentRangeEnd', 'commentReference',
  'footnoteReference', 'endnoteReference', 'altChunk', 'subDoc', 'dataBinding',
]);

/**
 * Strip from a story root what does not change what it shows: a block-,
 * row- or cell-level content control or custom XML element is unwrapped,
 * and bookmarks, content-control ids and Word 2010 paragraph and text ids
 * are dropped. A data-bound control (whose shown text Word refreshes from a
 * custom XML part) is not display-neutral, so `copyableDisplacedBlocks`
 * refuses one first. With `finalParagraphAfterTable` (comparison only, never
 * a copy), an empty plain paragraph that closes a story after a table is
 * dropped too.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
 */
function stripDisplayNeutralMarkup(root: Element, options: { finalParagraphAfterTable?: boolean } = {}): void {
  if (options.finalParagraphAfterTable) {
    // A story that ends in a table shows the empty paragraph mark after it
    // whether or not the part spells one out (Word adds it on open), so a
    // closing empty plain paragraph there reads the same as none.
    const blocks = directChildElements(root).filter((element) =>
      element.namespaceURI === OOXML.W_NS && element.localName !== 'sectPr');
    const last = blocks.at(-1);
    const beforeLast = blocks.at(-2);
    const isEmptyPlainParagraph = (paragraph: Element): boolean =>
      directChildElements(paragraph).every((child) =>
        child.localName === 'pPr' &&
        directChildElements(child).every((property) =>
          property.localName === 'rPr' && directChildElements(property).length === 0));
    if (
      last?.localName === 'p' && isEmptyPlainParagraph(last) &&
      beforeLast?.localName === 'tbl'
    ) {
      root.removeChild(last);
    }
  }
  for (const container of Array.from(root.getElementsByTagName('*')).reverse()) {
    if (
      container.namespaceURI !== OOXML.W_NS ||
      (container.localName !== 'sdt' && container.localName !== 'customXml') ||
      hasAncestor(container, 'p')
    ) {
      continue;
    }
    const content = container.localName === 'sdt'
      ? directChildElements(container).find((element) => element.localName === 'sdtContent')
      : container;
    const parent = container.parentNode!;
    for (const child of content
      ? directChildElements(content).filter((element) =>
        !(container.localName === 'customXml' && element.localName === 'customXmlPr'))
      : []) {
      parent.insertBefore(child, container);
    }
    parent.removeChild(container);
  }
  for (const element of Array.from(root.getElementsByTagName('*'))) {
    if (
      element.namespaceURI === OOXML.W_NS &&
      (element.localName === 'bookmarkStart' || element.localName === 'bookmarkEnd' ||
        (element.localName === 'id' && (element.parentNode as Element | null)?.localName === 'sdtPr'))
    ) {
      element.parentNode?.removeChild(element);
      continue;
    }
    element.removeAttributeNS(OOXML.W14_NS, 'paraId');
    element.removeAttributeNS(OOXML.W14_NS, 'textId');
    // A drawing's `wp:docPr/@id` only keeps drawings unique in the document;
    // a copy takes a fresh one (`renumberCopiedDrawings`).
    if (element.namespaceURI === WORDPROCESSING_DRAWING_NS && element.localName === 'docPr') {
      element.removeAttribute('id');
    }
  }
}

const VML_SHAPE_ID = /^_x0000_s(\d+)$/u;

/**
 * Give each copied DrawingML drawing a `wp:docPr/@id` of its own: the id
 * keeps drawings unique across the document, so a copy beside its source
 * takes the next unused one. A copied VML shape likewise takes the next
 * unused `o:spid`, so the copy in one part and its source in another do not
 * share a shape id (#1594). The VML shape `id` (its name) is kept.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 20.4.2.38
 * @see https://github.com/UseJunior/safe-docx/issues/1500
 * @see https://github.com/UseJunior/safe-docx/issues/1594
 */
function renumberCopiedDrawings(
  copies: readonly Element[],
  packageRoots: readonly Element[],
  allocated: Set<number> = new Set(),
  allocatedShapes: Set<number> = new Set(),
): void {
  let nextShapeId = Math.max(1025, maxOf(0, allocatedShapes) + 1);
  for (const root of packageRoots) {
    for (const element of Array.from(root.getElementsByTagName('*'))) {
      const match = VML_SHAPE_ID.exec(element.getAttributeNS(OFFICE_VML_NS, 'spid') ?? '');
      if (match && Number(match[1]) >= nextShapeId) nextShapeId = Number(match[1]) + 1;
    }
  }
  for (const copy of copies) {
    for (const element of [copy, ...Array.from(copy.getElementsByTagName('*'))]) {
      if (!element.hasAttributeNS(OFFICE_VML_NS, 'spid')) continue;
      element.setAttributeNS(OFFICE_VML_NS, element.getAttributeNodeNS(OFFICE_VML_NS, 'spid')!.name, `_x0000_s${nextShapeId}`);
      allocatedShapes.add(nextShapeId);
      nextShapeId += 1;
    }
  }
  let nextDocPrId = maxOf(0, allocated) + 1;
  for (const root of packageRoots) {
    for (const docPr of Array.from(root.getElementsByTagNameNS(WORDPROCESSING_DRAWING_NS, 'docPr'))) {
      const id = Number.parseInt(docPr.getAttribute('id') ?? '', 10);
      if (Number.isFinite(id) && id >= nextDocPrId) nextDocPrId = id + 1;
    }
  }
  for (const copy of copies) {
    for (const element of [copy, ...Array.from(copy.getElementsByTagName('*'))]) {
      if (element.namespaceURI === WORDPROCESSING_DRAWING_NS && element.localName === 'docPr') {
        element.setAttribute('id', String(nextDocPrId));
        allocated.add(nextDocPrId);
        nextDocPrId += 1;
      }
    }
  }
}

/**
 * The block content of a displaced story, ready to copy into a lifecycle
 * story, or `undefined` when it cannot be copied without a second package
 * resource: an object, a comment or note anchor, or any relationship
 * reference (a picture's `r:embed`, a linked image) would need its own
 * target in the carried part. A text box with no relationship reference
 * (VML or DrawingML) is self-contained and is copied; its drawing ids are
 * made unique where it is inserted (`renumberCopiedDrawings`, #1500).
 * Identifiers that must stay unique in the document are left to the story
 * that owns them, and block-level containers are unwrapped
 * (`stripDisplayNeutralMarkup`): `w:sdt` and `w:customXml` carry no revision
 * marker, so a container's paragraph would survive the projection that
 * removes the copy.
 */
function copyableDisplacedBlocks(partXml: string): Element[] | undefined {
  const root = parseXml(partXml).documentElement;
  for (const element of Array.from(root.getElementsByTagName('*'))) {
    if (UNCOPYABLE_DISPLACED_CONTENT.has(element.localName)) return undefined;
    for (let index = 0; index < element.attributes.length; index += 1) {
      if (element.attributes.item(index)?.namespaceURI === RELATIONSHIPS_NS) return undefined;
    }
  }
  stripDisplayNeutralMarkup(root);
  return directChildElements(root).filter((element) =>
    element.namespaceURI === OOXML.W_NS && element.localName !== 'sectPr');
}

/**
 * The story the side without a lifecycle story shows on the pages where the
 * comparison's own projection carries that story's part, projected to that
 * side, or `undefined` when there is nothing to copy (those pages show no
 * story there, or a blank one), when the pages disagree on the story, or
 * when the story cannot be copied (`copyableDisplacedBlocks`).
 *
 * Accept All (for a `deleted` story) or Reject All (for an `inserted` one)
 * of a removed section boundary carries its references onto a following
 * section that has none (Word's carry, #1144). The lifecycle story's content
 * is then all tracked the other way and shows blank, while the document on
 * that side shows the story the section inherited. A `w:sectPrChange`
 * snapshot is `CT_SectPrBase` and cannot hold the reference (#944), so the
 * display change is tracked as content: the displaced story's text, copied
 * into the carried part with the opposite marker.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.6
 * @see https://github.com/UseJunior/safe-docx/issues/1454
 * @see https://github.com/UseJunior/safe-docx/issues/1144
 */
export async function displacedLifecycleStoryXml(
  compared: Buffer,
  side: Buffer,
  outputPath: string,
  mode: 'inserted' | 'deleted',
): Promise<string | undefined> {
  const project = mode === 'deleted' ? acceptAllChanges : rejectAllChanges;
  const [comparedArchive, sideArchive] = await Promise.all([
    DocxArchive.load(compared),
    DocxArchive.load(side),
  ]);
  const comparedBindings = resolveEffectiveStoryBindings({
    documentXml: project(await comparedArchive.getDocumentXml()),
    relationshipsXml: await comparedArchive.getFile('word/_rels/document.xml.rels'),
    settingsXml: await readSettingsXml(comparedArchive),
  });
  const sideBindings = resolveEffectiveStoryBindings({
    documentXml: project(await sideArchive.getDocumentXml()),
    relationshipsXml: await sideArchive.getFile('word/_rels/document.xml.rels'),
    settingsXml: await readSettingsXml(sideArchive),
  });
  if (!comparedBindings.ok || !sideBindings.ok) return undefined;
  const sidePages = new Map(pageStorySlots(sideBindings).map(({ page, slot }) =>
    [[slot.sectionOrdinal, slot.kind, page].join('|'), slot.targetPath]));
  const displaced = new Set<string | undefined>();
  for (const { page, slot } of pageStorySlots(comparedBindings)) {
    if (slot.targetPath !== outputPath) continue;
    displaced.add(sidePages.get([slot.sectionOrdinal, slot.kind, page].join('|')));
  }
  const [targetPath] = displaced;
  if (displaced.size !== 1 || targetPath === undefined) return undefined;
  const partXml = await sideArchive.getFile(targetPath);
  if (partXml === null) return undefined;
  const projected = project(partXml);
  if (isBlankStoryPart(projected) || copyableDisplacedBlocks(projected) === undefined) return undefined;
  return projected;
}

/**
 * Make a replacement's final paragraph one whose mark neither projection
 * removes: a story's final paragraph mark always stays, so a marked one
 * would leave an empty trailing paragraph on the side that drops it. Two
 * paragraphs are joined (`joinReplacementFinalParagraph`). When the
 * inserted half ends in a table, the deleted half's last paragraph moves
 * after it and keeps its deleted runs, with its properties tracked against
 * none; when the deleted half ends in one, the inserted half's last
 * paragraph keeps its inserted runs with prior properties of none. A half
 * that ends in a block content control or custom XML element is passed in by
 * its last paragraph, inside the container (#1474); the deleted story's copy
 * is placed in that container, so the joined paragraph stays there. Either
 * projection then ends in a paragraph, which after a final table is the
 * empty paragraph mark Word keeps there. When both halves end in a table
 * (CT_HdrFtr allows it; Word itself always closes a story with a paragraph)
 * nothing is changed, and the projection check refuses the redline.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 */
function finishReplacementFinalParagraph(
  body: Element,
  deleted: Element | undefined,
  inserted: Element | undefined,
  pass: RevisionMarkingPass,
): void {
  const isW = (element: Element | undefined, ...names: string[]): element is Element =>
    !!element && element.namespaceURI === OOXML.W_NS && names.includes(element.localName);
  const end = directChildElements(body).find((element) => isW(element, 'sectPr')) ?? null;
  const unmark = (paragraph: Element, marker: 'ins' | 'del'): void => {
    const properties = directChildElements(paragraph).find((element) => isW(element, 'pPr'));
    const mark = properties && directChildElements(properties).find((element) => isW(element, 'rPr'));
    if (!properties || !mark) return;
    for (const element of directChildElements(mark).filter((child) => isW(child, marker))) mark.removeChild(element);
    if (directChildElements(mark).length === 0) properties.removeChild(mark);
  };
  if (isW(deleted, 'p') && isW(inserted, 'p')) {
    joinReplacementFinalParagraph(deleted, inserted, pass);
  } else if (isW(deleted, 'p')) {
    // After the inserted half's closing table, in whatever holds it.
    if (inserted?.parentNode && inserted.parentNode !== body) {
      inserted.parentNode.insertBefore(deleted, inserted.nextSibling);
    } else {
      body.insertBefore(deleted, end);
    }
    unmark(deleted, 'del');
    trackFinalParagraphPropertiesAgainstBlank(body, 'w:del', pass);
  } else if (isW(inserted, 'p')) {
    unmark(inserted, 'ins');
    trackFinalParagraphPropertiesAgainstBlank(body, 'w:ins', pass);
  }
}

/**
 * Join the last paragraph of a replacement's deleted half to the last
 * paragraph of its inserted half, the story's final paragraph, as Word's own
 * comparison writes a replaced final paragraph: the deleted runs go first,
 * the paragraph mark carries no insertion (a story's final paragraph mark is
 * never removed, so a marked one would leave an empty trailing paragraph on
 * the side that drops it), and the deleted paragraph's properties become
 * the `w:pPrChange` / `w:rPrChange` prior state. A paragraph that already
 * carries a property change keeps its marked mark.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 */
function joinReplacementFinalParagraph(
  deleted: Element | undefined,
  inserted: Element | undefined,
  pass: RevisionMarkingPass,
): void {
  const isW = (element: Element | undefined, ...names: string[]): element is Element =>
    !!element && element.namespaceURI === OOXML.W_NS && names.includes(element.localName);
  if (!isW(deleted, 'p') || !isW(inserted, 'p')) return;
  const propertiesOf = (paragraph: Element): Element | undefined =>
    directChildElements(paragraph).find((element) => isW(element, 'pPr'));
  const markOf = (properties: Element | undefined): Element | undefined =>
    properties && directChildElements(properties).find((element) => isW(element, 'rPr'));
  const deletedProperties = propertiesOf(deleted);
  const deletedMark = markOf(deletedProperties);
  const document = inserted.ownerDocument!;
  let insertedProperties = propertiesOf(inserted);
  const insertedMark = markOf(insertedProperties);
  if (
    [deletedProperties, insertedProperties].some((properties) =>
      properties && directChildElements(properties).some((element) => isW(element, 'pPrChange', 'sectPr'))) ||
    [deletedMark, insertedMark].some((mark) =>
      mark && directChildElements(mark).some((element) => isW(element, 'rPrChange', 'moveFrom', 'moveTo')))
  ) {
    return;
  }
  const baseProperties = (properties: Element | undefined): Element[] =>
    properties ? directChildElements(properties).filter((element) => !isW(element, 'rPr')) : [];
  const markFormatting = (mark: Element | undefined): Element[] =>
    mark ? directChildElements(mark).filter((element) => !isW(element, 'ins', 'del')) : [];
  const fingerprint = (elements: Element[]): string => elements.map(canonicalNode).join('');
  const change = (prior: Element[]): Element => {
    const record = createPropertyChangeRecord(document, 'pPrChange', pass.context);
    const snapshot = document.createElementNS(OOXML.W_NS, 'w:pPr');
    for (const element of prior) snapshot.appendChild(document.importNode(element, true));
    record.appendChild(snapshot);
    return record;
  };
  if (!insertedProperties) {
    insertedProperties = document.createElementNS(OOXML.W_NS, 'w:pPr');
    inserted.insertBefore(insertedProperties, inserted.firstChild);
  }
  // CT_ParaRPr: revision markers, formatting, then w:rPrChange.
  const priorMark = markFormatting(deletedMark);
  let mark = insertedMark;
  if (mark) {
    for (const marker of directChildElements(mark).filter((element) => isW(element, 'ins'))) {
      mark.removeChild(marker);
    }
  }
  if (fingerprint(priorMark) !== fingerprint(markFormatting(mark))) {
    if (!mark) {
      mark = document.createElementNS(OOXML.W_NS, 'w:rPr');
      insertedProperties.appendChild(mark);
    }
    const snapshot = document.createElementNS(OOXML.W_NS, 'w:rPr');
    for (const element of priorMark) snapshot.appendChild(document.importNode(element, true));
    mark.appendChild(buildRPrChangeElement(snapshot, pass.context));
  }
  if (mark && directChildElements(mark).length === 0) insertedProperties.removeChild(mark);
  // CT_PPr: the CT_PPrBase properties and the mark's w:rPr, then w:pPrChange.
  const priorProperties = baseProperties(deletedProperties);
  if (fingerprint(priorProperties) !== fingerprint(baseProperties(insertedProperties))) {
    insertedProperties.appendChild(change(priorProperties));
  }
  if (directChildElements(insertedProperties).length === 0) inserted.removeChild(insertedProperties);
  const content = directChildElements(inserted).find((element) => !isW(element, 'pPr')) ?? null;
  for (const child of Array.from(deleted.childNodes)) {
    if (child.nodeType === 1 && isW(child as Element, 'pPr')) continue;
    inserted.insertBefore(child, content);
  }
  deleted.parentNode?.removeChild(deleted);
}

/**
 * Shared marker for lifecycle stories. Every paragraph in the story, including
 * paragraphs inside tables and nested text boxes, receives a paragraph-mark
 * revision; every run that is not a drawing/VML carrier and is not already
 * inside a revision wrapper is wrapped. Runs inside `w:hyperlink` and
 * run-level `w:sdt` are included, since those containers admit run-level
 * revision elements. A simple field (`w:fldSimple`) is first rewritten as the
 * equivalent complex field, whose runs are then wrapped like any other: a
 * reader evaluates a simple field's instruction whether or not it caches a
 * result, so wrapping only the runs inside it would leave the field showing
 * on the side without the story (#1663). Every table row is tracked the same
 * way (`markLifecycleRow`), so a table's borders go with its content. A
 * displaced story (`LifecycleMarkingOptions.displacedStoryXml`) is copied in
 * and marked the opposite way.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @see https://github.com/UseJunior/safe-docx/issues/1454
 * @see https://github.com/UseJunior/safe-docx/issues/1663
 */
async function markLifecycleAncillaryStoryParagraphs(
  storyDocument: Buffer,
  preservedPackage: Buffer,
  author: string,
  date: Date | null,
  minimumRevisionId: number,
  markerTag: 'w:ins' | 'w:del',
  options: LifecycleMarkingOptions = {},
): Promise<{ document: Buffer; markedParagraphs: number; markedRows: number; displacedParagraphs: number; displacedRows: number }> {
  const archive = await DocxArchive.load(storyDocument);
  const document = parseXml(await archive.getDocumentXml());
  const body = document.getElementsByTagNameNS(OOXML.W_NS, 'body').item(0);
  if (!body) throw new Error('Compared ancillary story has no w:body');
  const preservedArchive = await DocxArchive.load(preservedPackage);
  const preservedRoots: Element[] = [document.documentElement];
  for (const path of preservedArchive.listFiles()) {
    if (!holdsAnnotationIds(path)) continue;
    const xml = await preservedArchive.getFile(path);
    if (!xml) continue;
    try {
      preservedRoots.push(parseXml(xml).documentElement);
    } catch {
      // Non-WordprocessingML extension parts are irrelevant to revision IDs.
    }
  }
  const pass = createRevisionMarkingPass(author, date, preservedRoots, minimumRevisionId);
  // Nested text-box paragraphs are marked on their own; every other paragraph
  // in the story (direct, table cell, block-level sdt) is marked here and
  // counted as one represented range. Every table row, nested ones included,
  // is tracked too.
  const markContent = (blocks: readonly Element[], tag: 'w:ins' | 'w:del'): { paragraphs: number; rows: number } => {
    let paragraphs = 0;
    let rows = 0;
    for (const block of blocks) {
      const isParagraph = block.namespaceURI === OOXML.W_NS && block.localName === 'p';
      for (const paragraph of [
        ...(isParagraph ? [block] : []),
        ...Array.from(block.getElementsByTagNameNS(OOXML.W_NS, 'p')),
      ]) {
        if (hasAncestorBelow(paragraph, body, 'txbxContent')) continue;
        paragraphs += 1;
        markLifecycleParagraph(paragraph, tag, pass);
        for (const textBox of Array.from(
          paragraph.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
        )) {
          for (const nestedParagraph of Array.from(
            textBox.getElementsByTagNameNS(OOXML.W_NS, 'p'),
          )) {
            markLifecycleParagraph(nestedParagraph, tag, pass);
          }
        }
      }
      for (const row of Array.from(block.getElementsByTagNameNS(OOXML.W_NS, 'tr'))) {
        if (markLifecycleRow(row, tag, pass)) rows += 1;
      }
    }
    return { paragraphs, rows };
  };
  const storyBlocks = directChildElements(body).filter(
    (element) => !(element.namespaceURI === OOXML.W_NS && element.localName === 'sectPr'),
  );
  const marked = markContent(storyBlocks, markerTag);
  // The displaced story goes where a replacement's other half would: its
  // copy is inserted after a deleted story's content, or deleted ahead of an
  // inserted story's content, so the final paragraph is the one the side
  // keeping the story shows last.
  let displaced = { paragraphs: 0, rows: 0 };
  const displacedBlocks = options.displacedStoryXml === undefined
    ? undefined
    : copyableDisplacedBlocks(options.displacedStoryXml);
  if (displacedBlocks && displacedBlocks.length > 0) {
    const imported = displacedBlocks.map((block) => document.importNode(block, true) as Element);
    renumberCopiedDrawings(imported, preservedRoots, options.allocatedDrawingIds, options.allocatedShapeIds);
    // A half's last block may be a container; its last paragraph is the one
    // that closes the story.
    const closing = (half: readonly Element[]): Element | undefined => {
      let last = half.at(-1);
      while (last && last.namespaceURI === OOXML.W_NS && (last.localName === 'sdt' || last.localName === 'customXml')) {
        const content: Element | undefined = last.localName === 'sdt'
          ? directChildElements(last).find((element) => element.namespaceURI === OOXML.W_NS && element.localName === 'sdtContent')
          : last;
        last = content && directChildElements(content).filter((element) =>
          element.namespaceURI === OOXML.W_NS && ['p', 'tbl', 'sdt', 'customXml'].includes(element.localName)).at(-1);
      }
      return last;
    };
    // A data-bound control shows text Word refreshes from a custom XML part,
    // so the copy must not be joined into one: such a story keeps its
    // container closed and the projection check refuses it, as before #1474.
    const storyClosing = body.getElementsByTagNameNS(OOXML.W_NS, 'dataBinding').length > 0
      ? storyBlocks.at(-1)
      : closing(storyBlocks);
    // A deleted story whose last paragraph sits in a block content control
    // or custom XML element (Word's page-number footer) takes the copy inside
    // that container, after the paragraph: the joined final paragraph then
    // stays in the container, so Reject All keeps the original's control and
    // Accept All leaves no emptied paragraph in it (#1474).
    const containedFinal = storyClosing?.localName === 'p' && storyClosing.parentNode !== body ? storyClosing : undefined;
    const [parent, before] = markerTag === 'w:del'
      ? containedFinal
        ? [containedFinal.parentNode as Element, containedFinal.nextSibling]
        : [body, directChildElements(body).find((element) =>
          element.namespaceURI === OOXML.W_NS && element.localName === 'sectPr') ?? null]
      : [body, storyBlocks[0] ?? null];
    for (const block of imported) parent.insertBefore(block, before);
    displaced = markContent(imported, markerTag === 'w:del' ? 'w:ins' : 'w:del');
    const [deletedClosing, insertedClosing] = markerTag === 'w:del'
      ? [storyClosing, closing(imported)]
      : [closing(imported), storyClosing];
    finishReplacementFinalParagraph(body, deletedClosing, insertedClosing, pass);
  }
  if (options.blankFinalParagraph) {
    trackFinalParagraphPropertiesAgainstBlank(body, markerTag, pass);
  }
  archive.setDocumentXml(serializer.serializeToString(document));
  return {
    document: await archive.save(),
    markedParagraphs: marked.paragraphs,
    markedRows: marked.rows,
    displacedParagraphs: displaced.paragraphs,
    displacedRows: displaced.rows,
  };
}

/**
 * What a projected document shows in its headers and footers: one entry per
 * section, kind and kind of page (first, odd, even), naming the content of the
 * story that page uses after inheritance, with the bound part projected the
 * same way. Keying by page rather than by reference type means a display
 * switch (`w:titlePg`, `w:evenAndOddHeaders`) that moves a page onto another
 * story changes the inventory. A blank part's pages carry `null` content and
 * are left out of the comparison, so a page showing a story whose content was
 * entirely a tracked insertion (rejected) or deletion (accepted) reads the
 * same as a page with no story at all.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.1
 * @see https://github.com/UseJunior/safe-docx/issues/1204
 */
async function displayedStoryProjectionInventory(
  archive: DocxArchive,
  documentXml: string,
  projection: 'accept' | 'reject',
): Promise<DisplayedStoryPage[]> {
  const { bindings, parts } = await readBoundStories(archive, documentXml);
  const projectedParts = new Map<string, string | null>();
  const shown = (targetPath: string, displayOnly = false): string | null => {
    const key = `${displayOnly ? 'display' : 'exact'}|${targetPath}`;
    if (!projectedParts.has(key)) {
      projectedParts.set(key, projectedStoryContent(parts.get(targetPath)!, projection, displayOnly));
    }
    return projectedParts.get(key)!;
  };
  const inventory: DisplayedStoryPage[] = [
    { key: 'sections', content: String(bindings.sectionCount) },
  ];
  for (const { page, slot } of pageStorySlots(bindings)) {
    if (slot.targetPath === undefined) continue;
    inventory.push({
      key: [slot.sectionOrdinal, slot.kind, page].join('|'),
      targetPath: slot.targetPath,
      content: shown(slot.targetPath),
      displayContent: shown(slot.targetPath, true),
    });
  }
  return inventory;
}

/** One page entry of `displayedStoryProjectionInventory`. */
interface DisplayedStoryPage {
  /** Section ordinal, story kind and kind of page; `sections` for the section count. */
  key: string;
  /** The part the page shows, after inheritance. */
  targetPath?: string;
  /** What the part shows, or `null` when it shows nothing (a blank page reads as no story). */
  content: string | null;
  /** `content` without display-neutral markup (`stripDisplayNeutralMarkup`). */
  displayContent?: string | null;
}

/**
 * Whether a header/footer story's own comparison shows the revised story after
 * Accept All and the original story after Reject All, judged as the package
 * projection check judges each page (`projectedStoryContent`).
 *
 * The eligibility scaffold pairs table rows by their scaffold
 * (`removeUnpairedTrackableRows`); the story comparison pairs them by their
 * text. Where the two pairings differ, a kept row can carry a scaffold change
 * no revision records, such as a renamed content control. Such a story is left
 * uncompared, so it stays listed, instead of failing the package projection
 * check and aborting the comparison.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @see https://github.com/UseJunior/safe-docx/issues/1467
 */
export async function storyComparisonReproducesBothSides(
  original: Buffer,
  revised: Buffer,
  compared: Buffer,
  changes: readonly UnrepresentedChange[] = [],
): Promise<boolean> {
  const [originalXml, revisedXml, comparedXml] = await Promise.all(
    [original, revised, compared].map(async (buffer) => (await DocxArchive.load(buffer)).getDocumentXml()),
  );
  return projectedStoryContent(comparedXml!, 'accept') === projectedStoryContent(revisedXml!, 'accept')
    && projectedStoryContent(comparedXml!, 'reject', false, changes) ===
      projectedStoryContent(originalXml!, 'reject', false, changes);
}

/**
 * Whether a compared story wraps a table row or cell in a revision wrapper
 * (`w:ins`, `w:del`, `w:moveFrom`, `w:moveTo`), directly or through a content
 * control or custom XML element. Those wrappers hold run content only
 * (`CT_RunTrackChange`); a whole-row insertion or deletion is recorded inside
 * `w:trPr` instead, and a cell has no such wrapper at all. The unguarded story
 * comparison can emit one for a cell added beside a cell-level content
 * control; that output is refused, not published.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.78
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.65
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @see https://github.com/UseJunior/safe-docx/issues/1469
 */
export async function revisionWrapsTableStructure(compared: Buffer): Promise<boolean> {
  const document = parseXml(await (await DocxArchive.load(compared)).getDocumentXml());
  const holdsTableStructure = (element: Element): boolean => directChildElements(element).some((child) =>
    isWordElement(child, 'tr', 'tc')
    || (isWordElement(child, 'sdt', 'sdtContent', 'customXml') && holdsTableStructure(child)));
  return Array.from(document.getElementsByTagNameNS(OOXML.W_NS, '*'))
    .some((element) => REVISION_WRAPPER_NAMES.has(element.localName) && holdsTableStructure(element));
}

/** Exclude only measured property names at the original story's reported paragraphs. */
function withoutReportedProperties(xml: string, changes: readonly UnrepresentedChange[]): string {
  const document = parseXml(xml);
  const paragraphs = Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'p'))
    .filter((paragraph) => !hasAncestor(paragraph, 'txbxContent'));
  for (const { formatting } of changes) {
    if (!formatting || formatting.textBoxIndex !== undefined) continue;
    const paragraph = paragraphs[formatting.paragraphIndex];
    if (!paragraph) continue;
    // Table properties belong to the enclosing cell, row or table. Keep
    // every grid and merge property in the structural comparison.
    for (let parent = paragraph.parentElement; parent; parent = parent.parentElement) {
      if (!isWordElement(parent, 'tc', 'tr', 'tbl')) continue;
      const properties = directChildElements(parent).find((element) => isWordElement(element, parent!.localName + 'Pr'));
      if (!properties) continue;
      for (const child of directChildElements(properties)) {
        if (child.namespaceURI !== OOXML.W_NS || isWordElement(child, 'gridSpan', 'vMerge', 'hMerge', 'gridBefore', 'gridAfter')) continue;
        if (formatting.properties.includes('w:' + child.localName)) properties.removeChild(child);
      }
      if (!properties.firstChild) parent.removeChild(properties);
    }
    for (const properties of Array.from(paragraph.getElementsByTagNameNS(OOXML.W_NS, '*'))) {
      if (!isWordElement(properties, 'pPr', 'rPr') || hasAncestor(properties, 'txbxContent')) continue;
      const names: Readonly<Record<string, string>> = properties.localName === 'pPr'
        ? PARAGRAPH_PROPERTY_FRIENDLY_NAMES : RUN_PROPERTY_FRIENDLY_NAMES;
      for (const child of directChildElements(properties)) {
        if (child.namespaceURI !== OOXML.W_NS || child.localName === 'sectPr') continue;
        const tag = 'w:' + child.localName;
        if (formatting.properties.includes(names[tag] ?? tag) ||
          (properties.localName === 'pPr' && formatting.properties.includes('w:pPr') &&
            !isWordElement(child, 'rPr', 'pPrChange'))) properties.removeChild(child);
      }
    }
  }
  return serializer.serializeToString(document);
}

/** A projected story part's content, or `null` when it shows nothing. */
function projectedStoryContent(
  partXml: string,
  projection: 'accept' | 'reject',
  displayOnly = false,
  changes: readonly UnrepresentedChange[] = [],
): string | null {
  let projectedXml = (projection === 'accept' ? acceptAllChanges : rejectAllChanges)(partXml);
  if (projection === 'reject' && changes.some((change) => change.scope === 'formatting')) {
    projectedXml = withoutReportedProperties(projectedXml, changes);
  }
  if (isBlankStoryPart(projectedXml)) return null;
  if (displayOnly) {
    const document = parseXml(projectedXml);
    stripDisplayNeutralMarkup(document.documentElement, { finalParagraphAfterTable: true });
    // A VML shape's `o:spid` only keeps shapes unique in the package; a
    // displaced copy takes a fresh one (`renumberCopiedDrawings`, #1594).
    for (const element of Array.from(document.getElementsByTagName('*'))) {
      element.removeAttributeNS(OFFICE_VML_NS, 'spid');
    }
    projectedXml = serializer.serializeToString(document);
  }
  projectedXml = withEquivalentFieldAndBookmarkForms(projectedXml);
  return [
    ordinaryStoryScaffoldFingerprint(projectedXml),
    extractRoundTripComparisonText(projectedXml),
  ].join('|');
}

/**
 * Replace a simple field (`w:fldSimple`) with the equivalent complex field in
 * place: begin, instruction, separate, the cached result and end, the
 * field-character runs taking the result's run properties. This is the form
 * the comparison gives a simple field it inserts or deletes, since a run
 * revision admits only run content (see `expandRevisionWrappedSimpleFields`
 * in `taggedTreeSerializer.ts`). Callers expand innermost first.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 */
function replaceSimpleFieldWithComplexForm(field: Element): void {
  const document = field.ownerDocument!;
  const isW = (element: Element, localName: string): boolean =>
    element.namespaceURI === OOXML.W_NS && element.localName === localName;
  const content = directChildElements(field);
  const fieldData = content.find((child) => isW(child, 'fldData'));
  const result = content.filter((child) => child !== fieldData);
  const firstResultRun = result.flatMap((child) =>
    isW(child, 'r') ? [child] : Array.from(child.getElementsByTagNameNS(OOXML.W_NS, 'r')))[0];
  const resultProperties = firstResultRun
    ? directChildElements(firstResultRun).find((child) => isW(child, 'rPr'))
    : undefined;
  const controlRun = (control: Element): Element => {
    const run = document.createElementNS(OOXML.W_NS, 'w:r');
    if (resultProperties) {
      const properties = resultProperties.cloneNode(true) as Element;
      for (const change of directChildElements(properties).filter((child) => isW(child, 'rPrChange'))) {
        properties.removeChild(change);
      }
      run.appendChild(properties);
    }
    run.appendChild(control);
    return run;
  };
  const fieldCharacter = (type: 'begin' | 'separate' | 'end'): Element => {
    const control = document.createElementNS(OOXML.W_NS, 'w:fldChar');
    control.setAttributeNS(OOXML.W_NS, 'w:fldCharType', type);
    if (type === 'begin') {
      for (const flag of ['fldLock', 'dirty']) {
        const value = field.getAttributeNS(OOXML.W_NS, flag);
        if (value !== null && value !== '') control.setAttributeNS(OOXML.W_NS, `w:${flag}`, value);
      }
      if (fieldData) control.appendChild(fieldData.cloneNode(true));
    }
    return controlRun(control);
  };
  const instruction = document.createElementNS(OOXML.W_NS, 'w:instrText');
  instruction.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  instruction.appendChild(document.createTextNode(field.getAttributeNS(OOXML.W_NS, 'instr') ?? ''));
  const parent = field.parentNode!;
  for (const item of [fieldCharacter('begin'), controlRun(instruction), fieldCharacter('separate'), ...result, fieldCharacter('end')]) {
    parent.insertBefore(item, field);
  }
  parent.removeChild(field);
}

/**
 * Write a projected story in one form where two forms display the same:
 *
 * - a simple field (`w:fldSimple`) as the equivalent complex field, the form
 *   the comparison gives a simple field it inserts or deletes, since a run
 *   revision admits only run content (see `expandRevisionWrappedSimpleFields`
 *   in `taggedTreeSerializer.ts`): begin, instruction, separate, the cached
 *   result and end, the field-character runs taking the result's run
 *   properties;
 * - each bookmark's `w:id` as its ordinal in the story, since the id only
 *   pairs a `w:bookmarkStart` with its `w:bookmarkEnd` and the comparison
 *   renumbers it to keep ids unique across the package.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
 * @see https://github.com/UseJunior/safe-docx/issues/1467
 */
function withEquivalentFieldAndBookmarkForms(xml: string): string {
  const document = parseXml(xml);
  // Innermost first, so an outer field's result already holds complex fields.
  for (const field of Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'fldSimple')).reverse()) {
    replaceSimpleFieldWithComplexForm(field);
  }
  const ordinals = new Map<string, string>();
  for (const element of Array.from(document.getElementsByTagNameNS(OOXML.W_NS, '*'))) {
    if (element.localName !== 'bookmarkStart' && element.localName !== 'bookmarkEnd') continue;
    const id = element.getAttributeNS(OOXML.W_NS, 'id');
    if (id === null) continue;
    if (!ordinals.has(id)) ordinals.set(id, String(ordinals.size));
    element.setAttributeNS(OOXML.W_NS, 'w:id', ordinals.get(id)!);
  }
  return serializer.serializeToString(document);
}

/**
 * The header/footer parts the comparison left out of the redline: each part a
 * listed `header` or `footer` entry names in the revised package (which the
 * output carries) and no story comparison wrote. The output shows the revised
 * story there in both projections.
 */
function listedUncomparedStoryParts(
  revisedDocumentXml: string,
  revisedRelationshipsXml: string | null,
  unrepresented: UnrepresentedStoryParts,
): Set<string> {
  const bindings = auditSectPr(revisedDocumentXml, revisedRelationshipsXml).bindings;
  const parts = new Set<string>();
  for (const change of unrepresented.changes) {
    if ((change.scope !== 'header' && change.scope !== 'footer') || change.kind === 'removed') continue;
    for (const binding of bindings) {
      if (
        binding.sectionOrdinal === change.sectionIndex &&
        binding.kind === change.scope &&
        binding.role === change.role &&
        !unrepresented.comparedPartPaths.has(binding.targetPath)
      ) {
        parts.add(binding.targetPath);
      }
    }
  }
  return parts;
}

/**
 * Refuse a comparison whose header/footer listing would excuse a story no
 * story comparison wrote: each listed `header` or `footer` entry must name
 * revised parts a story comparison carried, and none may name a removed
 * slot. A redline built on section-aligned fallback pairs (#1502) may list
 * only positions whose stories it tracks in place, because the projection
 * check reads displayed pages only and a slot the section settings do not
 * display (a first or even page that is switched off) is never inspected.
 * Every other listed scope except `drawing` (a content control, a picture,
 * a section) is refused too: the fallback only replaces an abort, so it must
 * yield a full redline rather than a partial one.
 */
export async function assertListedStoryPartsCompared(
  revised: Buffer,
  unrepresented: UnrepresentedStoryParts,
): Promise<void> {
  const archive = await DocxArchive.load(revised);
  const uncompared = listedUncomparedStoryParts(
    await archive.getDocumentXml(),
    await archive.getFile('word/_rels/document.xml.rels'),
    unrepresented,
  );
  const removed = unrepresented.changes.filter(
    (change) => (change.scope === 'header' || change.scope === 'footer') && change.kind === 'removed',
  );
  const outsideStories = unrepresented.changes.filter(
    (change) => change.scope !== 'drawing' && change.scope !== 'header' && change.scope !== 'footer' &&
      !(change.scope === 'formatting' && change.formatting?.projection === 'reject'),
  );
  if (uncompared.size === 0 && removed.length === 0 && outsideStories.length === 0) return;
  throw new UnsupportedTextBoxRevisionError([
    ...[...uncompared].sort().map((partPath) => ({
      index: 0,
      partPath,
      reason: 'section-aligned header/footer pairing would list a story no story comparison tracked',
    })),
    ...removed.map((change) => ({
      index: 0,
      partPath: 'word/document.xml',
      reason: `section-aligned header/footer pairing would list a removed ${change.scope} slot (section ${change.sectionIndex}, ${change.role})`,
    })),
    ...outsideStories.map((change) => ({
      index: 0,
      partPath: 'word/document.xml',
      reason: `section-aligned header/footer pairing would publish beside a listed ${change.scope} change (section ${change.sectionIndex})`,
    })),
  ]);
}

/** The header/footer changes a comparison lists, for the package projection check. */
export interface UnrepresentedStoryParts {
  /** The comparison's `unrepresentedChanges`. */
  changes: readonly UnrepresentedChange[];
  /** Output parts a header/footer story comparison wrote. */
  comparedPartPaths: ReadonlySet<string>;
  /**
   * Output parts holding a displaced story's copy (`displacedLifecycleStoryXml`).
   * A page showing one is compared without display-neutral markup on both
   * sides: the copy unwraps the containers and drops the identifiers the
   * displaced story keeps (#1454).
   */
  displacedCopyPartPaths?: ReadonlySet<string>;
}

/**
 * Validate the header/footer stories each section shows after accept-all and
 * reject-all, independent of physical part allocation.
 *
 * Word shows effective bindings, not the literal references: Accept All and
 * Reject All carry a removed section boundary's references onto a following
 * section that has none (#1144), and a section without a reference of some
 * type shows the previous section's story of that type. The check therefore
 * projects with the carry, resolves each section's slots through
 * inheritance, and compares what the first, odd and even pages of each
 * section show (`w:titlePg` and `w:evenAndOddHeaders` decide which story a
 * page uses); a story that projects to blank counts as no story. The inputs
 * reach this check with the same `w:evenAndOddHeaders`, the value the compared
 * package carries: where the documents differ, the comparison turns it on in
 * both first and reports the switch (`alignEvenAndOddHeaders`, #1665), so
 * each projection is held to its source document read with even pages on.
 *
 * A header or footer the comparison lists in `unrepresentedChanges` and does
 * not compare as a story is carried as the revised part, so a page showing it
 * is held to that part's own Reject All rather than the original's; a change
 * left out in one slot no longer refuses the redline of another (#1391). The
 * slot is excluded only while it stays listed.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.3
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.1
 * @see https://github.com/UseJunior/safe-docx/issues/726
 * @see https://github.com/UseJunior/safe-docx/issues/1204
 * @see https://github.com/UseJunior/safe-docx/issues/1391
 */
export async function assertAncillaryTextBoxStoryProjection(
  original: Buffer,
  revised: Buffer,
  compared: Buffer,
  unrepresented?: UnrepresentedStoryParts,
): Promise<void> {
  const [originalArchive, revisedArchive, comparedArchive] = await Promise.all([
    DocxArchive.load(original),
    DocxArchive.load(revised),
    DocxArchive.load(compared),
  ]);
  const [originalXml, revisedXml, comparedXml] = await Promise.all([
    originalArchive.getDocumentXml(),
    revisedArchive.getDocumentXml(),
    comparedArchive.getDocumentXml(),
  ]);
  const [
    expectedOriginal,
    expectedRevised,
    rejectedCompared,
    acceptedCompared,
  ] = await Promise.all([
    displayedStoryProjectionInventory(
      originalArchive,
      rejectAllChanges(originalXml),
      'reject',
    ),
    displayedStoryProjectionInventory(
      revisedArchive,
      acceptAllChanges(revisedXml),
      'accept',
    ),
    displayedStoryProjectionInventory(
      comparedArchive,
      rejectAllChanges(comparedXml),
      'reject',
    ),
    displayedStoryProjectionInventory(
      comparedArchive,
      acceptAllChanges(comparedXml),
      'accept',
    ),
  ]);
  // A page showing a listed part no story comparison wrote shows the revised
  // story after Reject All too (#1391): it is held to the revised part's own
  // Reject All instead of the original. Every other page keeps exact parity,
  // and Accept All is held to the revised document everywhere.
  const excludedPartPaths = unrepresented
    ? listedUncomparedStoryParts(
      revisedXml,
      await revisedArchive.getFile('word/_rels/document.xml.rels'),
      unrepresented,
    )
    : new Set<string>();
  // A page that shows a displaced story's copy after either projection is
  // compared by what it displays, on both sides (#1454).
  const displacedCopyPaths = unrepresented?.displacedCopyPartPaths ?? new Set<string>();
  const displayKeys = new Set(
    [...rejectedCompared, ...acceptedCompared]
      .filter((page) => page.targetPath !== undefined && displacedCopyPaths.has(page.targetPath))
      .map((page) => page.key),
  );
  // Blank pages stay in the inventory until here, so a listed part that
  // shows nothing still replaces the original's expectation for its pages.
  const expectedRejected = new Map(expectedOriginal.map((page) => [page.key, page.content]));
  const heldToRevisedKeys = new Set<string>();
  for (const page of rejectedCompared) {
    if (page.targetPath === undefined || !excludedPartPaths.has(page.targetPath)) continue;
    heldToRevisedKeys.add(page.key);
    const revisedPartXml = await revisedArchive.getFile(page.targetPath);
    expectedRejected.set(
      page.key,
      revisedPartXml === null ? null : projectedStoryContent(revisedPartXml, 'reject', displayKeys.has(page.key)),
    );
  }
  for (const page of expectedOriginal) {
    if (displayKeys.has(page.key) && !heldToRevisedKeys.has(page.key)) {
      expectedRejected.set(page.key, page.displayContent ?? null);
    }
  }
  // Recheck the exact page binding after splicing. Only the reported original
  // properties may differ. A changed field, paragraph or other page still fails.
  for (const page of rejectedCompared) {
    if (!page.targetPath || heldToRevisedKeys.has(page.key) || displayKeys.has(page.key)) continue;
    const changes = unrepresented?.changes.filter(({ formatting }) =>
      formatting && (formatting.outputPartPath ?? formatting.partPath) === page.targetPath && formatting.textBoxIndex === undefined);
    if (!changes?.length || expectedRejected.get(page.key) === page.content) continue;
    const originalPath = expectedOriginal.find((entry) => entry.key === page.key)?.targetPath;
    if (!originalPath || changes.some(({ formatting }) => formatting?.partPath !== originalPath)) continue;
    const before = await originalArchive.getFile(originalPath);
    const after = await comparedArchive.getFile(page.targetPath);
    if (before && after && projectedStoryContent(before, 'reject', false, changes) ===
      projectedStoryContent(after, 'reject', false, changes)) expectedRejected.set(page.key, page.content);
  }
  const pageContent = (page: DisplayedStoryPage): [string, string | null] =>
    [page.key, displayKeys.has(page.key) ? page.displayContent ?? null : page.content];
  const listed = (pages: Iterable<[string, string | null]>): string[] =>
    [...pages]
      .filter((entry): entry is [string, string] => entry[1] !== null)
      .map(([key, content]) => `${key}|${content}`)
      .sort();
  const expectedRejectedPages = listed(expectedRejected);
  const rejectedComparedPages = listed(rejectedCompared.map(pageContent));
  const expectedRevisedPages = listed(expectedRevised.map(pageContent));
  const acceptedComparedPages = listed(acceptedCompared.map(pageContent));
  if (
    JSON.stringify(expectedRejectedPages) !== JSON.stringify(rejectedComparedPages) ||
    JSON.stringify(expectedRevisedPages) !== JSON.stringify(acceptedComparedPages)
  ) {
    const digest = (items: string[]): string =>
      createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0, 12);
    throw new UnsupportedTextBoxRevisionError([{
      index: 0,
      partPath: 'word/document.xml',
      container: divergentStoryPages([
        ['Reject All', expectedRejectedPages, rejectedComparedPages],
        ['Accept All', expectedRevisedPages, acceptedComparedPages],
      ]),
      reason:
        'assembled relationship-selected stories failed accept/reject package projection validation ' +
        `(original ${digest(expectedRejectedPages)} != ${digest(rejectedComparedPages)}; ` +
        `revised ${digest(expectedRevisedPages)} != ${digest(acceptedComparedPages)})`,
    }]);
  }
}

/**
 * Names the header/footer pages whose displayed story differs between the
 * expected and the compared projection, from the `key|content` entries the
 * package projection check compares (`DisplayedStoryPage.key` is the section
 * ordinal, story kind and kind of page, or `sections`).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1420
 */
function divergentStoryPages(
  projections: ReadonlyArray<readonly [string, readonly string[], readonly string[]]>,
): string {
  const pages: string[] = [];
  for (const [projection, expected, actual] of projections) {
    const byKey = (entries: readonly string[]): Map<string, string> => {
      const map = new Map<string, string>();
      for (const entry of entries) {
        const parts = entry.split('|');
        const keyLength = parts[0] === 'sections' ? 1 : 3;
        map.set(parts.slice(0, keyLength).join('|'), parts.slice(keyLength).join('|'));
      }
      return map;
    };
    const expectedByKey = byKey(expected);
    const actualByKey = byKey(actual);
    const keys = [...new Set([...expectedByKey.keys(), ...actualByKey.keys()])].sort();
    for (const key of keys) {
      if (expectedByKey.get(key) === actualByKey.get(key)) continue;
      const [ordinal, kind, page] = key.split('|');
      pages.push(key === 'sections'
        ? `${projection} section count`
        : `${projection} section ${Number(ordinal) + 1} ${page} ${kind}`);
    }
  }
  return `word/document.xml header/footer story binding (${pages.join('; ') || 'unlocated'})`;
}

/**
 * Fail closed when a comparison would need to place tracked revision markup
 * inside a text-box story. The atomizer currently treats the containing VML or
 * DrawingML object as atomic, and wrapping the changed object produces a DOCX
 * that Microsoft Word rejects as unreadable.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/647
 */
export function assertTextBoxContentUnchanged(
  originalDocumentXml: string,
  revisedDocumentXml: string,
): void {
  const originalTextBoxes = textBoxes(originalDocumentXml);
  const revisedTextBoxes = textBoxes(revisedDocumentXml);
  const count = Math.max(originalTextBoxes.length, revisedTextBoxes.length);
  const changes: TextBoxRevisionChange[] = [];

  // Hash every stored copy, not only the rendered one: a change confined to an
  // `mc:Fallback` twin is still a change this guard has to refuse. Only the
  // reported ordinal counts visually, so `#w:txbxContent[N]` names a box a
  // reader can actually find.
  const signature = (
    group: MarkupCompatibilityGroup | undefined,
  ): string | undefined =>
    group
      ? createHash('sha256')
          .update(allCopies(group).map(canonicalNode).join('\u0000'))
          .digest('hex')
      : undefined;

  for (let index = 0; index < count; index++) {
    const originalTextBox = originalTextBoxes[index];
    const revisedTextBox = revisedTextBoxes[index];
    if (signature(originalTextBox) === signature(revisedTextBox)) continue;

    changes.push({
      index,
      originalParagraphId: originalTextBox
        ? textBoxParagraphId(originalTextBox.selected)
        : undefined,
      revisedParagraphId: revisedTextBox
        ? textBoxParagraphId(revisedTextBox.selected)
        : undefined,
    });
  }

  if (changes.length > 0) throw new UnsupportedTextBoxRevisionError(changes);
}

/**
 * Fail closed when the assembled main story does not project to both inputs.
 *
 * Either input may carry pending revisions of its own (#1464). The compared
 * document keeps them and layers the comparison's revisions on top, so its
 * Accept All must read as the revised document's Accept All and its Reject
 * All as the original's Reject All: the law the outer comparison's own gate
 * holds. Held to the raw input text instead, a pending insertion or deletion
 * reads as a difference no assembly can remove (#1486).
 *
 * The check judges `word/document.xml` only; a header or footer part is held
 * to its pages by `assertAncillaryTextBoxStoryProjection`. A failure names
 * the first body text box whose text differs in either projection, so the
 * locator points at a box a reader can find; when every box reads the same,
 * the reason says the text outside them failed.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @see https://github.com/UseJunior/safe-docx/issues/1486
 * @see https://github.com/UseJunior/safe-docx/issues/1464
 */
export function assertAssembledBodyRoundTrip(
  originalDocumentXml: string,
  revisedDocumentXml: string,
  comparedDocumentXml: string,
): void {
  const pairs: Array<[expected: string, actual: string]> = [
    // A contents entry's page number is read as its live field, by the entry's
    // paragraph style: after a merge, the surviving mark's, as in Word (#1664).
    [projectWithSurvivingMarkProperties(revisedDocumentXml, 'accept'), projectWithSurvivingMarkProperties(comparedDocumentXml, 'accept')],
    [projectWithSurvivingMarkProperties(originalDocumentXml, 'reject'), projectWithSurvivingMarkProperties(comparedDocumentXml, 'reject')],
  ];
  const failed = pairs.filter(([expected, actual]) => !compareTexts(
    extractRoundTripComparisonText(expected),
    extractRoundTripComparisonText(actual),
  ).normalizedIdentical);
  if (failed.length === 0) return;
  // Every stored copy counts, as it does in the whole-body text above: a
  // difference confined to an `mc:Fallback` twin still names its box. Copies
  // are judged with the same normalization as the whole body.
  const boxCopyTexts = (xml: string): string[][] => textBoxes(xml).map((group) =>
    allCopies(group).map((copy) => extractRoundTripComparisonText(serializer.serializeToString(copy))));
  const sameBox = (expected: string[] | undefined, actual: string[] | undefined): boolean =>
    expected !== undefined && actual !== undefined && expected.length === actual.length &&
    expected.every((text, copy) => compareTexts(text, actual[copy]!).normalizedIdentical);
  let divergentBox: number | undefined;
  for (const [expected, actual] of failed) {
    const [expectedBoxes, actualBoxes] = [boxCopyTexts(expected), boxCopyTexts(actual)];
    const count = Math.max(expectedBoxes.length, actualBoxes.length);
    for (let index = 0; index < count && divergentBox === undefined; index++) {
      if (!sameBox(expectedBoxes[index], actualBoxes[index])) divergentBox = index;
    }
    if (divergentBox !== undefined) break;
  }
  throw new UnsupportedTextBoxRevisionError([{
    index: divergentBox ?? 0,
    partPath: 'word/document.xml',
    reason: divergentBox === undefined
      ? 'assembled nested stories failed accept/reject round-trip validation in the body text outside its text boxes'
      : 'assembled nested stories failed accept/reject round-trip validation',
  }]);
}


async function readBoundStories(archive: DocxArchive, documentXml: string) {
  const relationshipsXml = await archive.getFile('word/_rels/document.xml.rels');
  const preliminary = auditSectPr(documentXml, relationshipsXml);
  if (!preliminary.ok) {
    throw new UnsupportedTextBoxRevisionError(
      unsupportedBindingChanges(preliminary.issues),
    );
  }
  const parts = new Map<string, string>();
  for (const targetPath of new Set(
    preliminary.bindings.map((binding) => binding.targetPath),
  )) {
    const xml = await archive.getFile(targetPath);
    if (xml !== null) parts.set(targetPath, xml);
  }
  const bindings = resolveEffectiveStoryBindings({
    documentXml,
    relationshipsXml,
    settingsXml: await readSettingsXml(archive),
    packageParts: parts,
  });
  if (!bindings.ok) {
    throw new UnsupportedTextBoxRevisionError(
      unsupportedBindingChanges(bindings.issues),
    );
  }
  return { archive, bindings, parts };
}

/** Link boundaries in story order, independent of paragraph IDs and run splits. */
function hyperlinkSpans(xml: string): string {
  const spans: unknown[] = [];
  let offset = 0;
  function visit(node: Element): void {
    const name = node.namespaceURI === OOXML.W_NS ? node.localName : '';
    const start = offset;
    if (name === 't' || name === 'instrText') offset += node.textContent?.length ?? 0;
    if (['p', 'tab', 'br', 'cr', 'drawing', 'pict', 'sym', 'fldChar'].includes(name)) offset++;
    for (const child of directChildElements(node)) visit(child);
    if (name === 'hyperlink') {
      spans.push([start, offset, node.getAttributeNS(OOXML.W_NS, 'anchor'),
        node.getAttributeNS(OOXML.W_NS, 'docLocation'), node.hasAttributeNS(RELATIONSHIPS_NS, 'id')]);
    }
  }
  visit(parseXml(xml).documentElement);
  return JSON.stringify(spans);
}

/**
 * Prove every inherited slot after story assembly, including first and even
 * roles a later section can activate. A deleted story may project to blank.
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 */
export async function acceptedStoryBindingsMatch(
  revised: Buffer,
  compared: Buffer,
  displacedCopyPartPaths: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  async function read(bytes: Buffer) {
    const archive = await DocxArchive.load(bytes);
    return readBoundStories(archive, acceptAllChanges(await archive.getDocumentXml()));
  }
  const [expected, actual] = await Promise.all([read(revised), read(compared)]);
  if (expected.bindings.sectionCount !== actual.bindings.sectionCount) return false;
  const resolve = createResolvedStoryReader();
  const boxes = (xml: string) => Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
    (box) => serializer.serializeToString(box));
  const checked = new Set<string>();
  for (const [i, slot] of expected.bindings.slots.entries()) {
    const other = actual.bindings.slots[i];
    if (!other || slot.displayed !== other.displayed) return false;
    const key = JSON.stringify([slot.targetPath, other.targetPath]);
    if (checked.has(key)) continue;
    checked.add(key);
    const left = slot.targetPath && expected.parts.get(slot.targetPath);
    const right = other.targetPath && actual.parts.get(other.targetPath);
    if ((slot.targetPath && !left) || (other.targetPath && !right)) return false;
    const displaced = other.targetPath !== undefined && displacedCopyPartPaths.has(other.targetPath);
    const content = left ? projectedStoryContent(left, 'accept', displaced) : null;
    if (content !== (right ? projectedStoryContent(right, 'accept', displaced) : null)) return false;
    if (left && right && slot.targetPath && other.targetPath) {
      const a = acceptAllChanges(left);
      const b = acceptAllChanges(right);
      const source = await resolve(expected.archive, slot.targetPath, a);
      const output = await resolve(actual.archive, other.targetPath, b);
      if (!source || !output || source.references !== output.references) return false;
      if (hyperlinkSpans(a) !== hyperlinkSpans(b)) return false;
      const formatted = (xml: string) => {
        if (!displaced) return xml;
        const doc = parseXml(xml);
        stripDisplayNeutralMarkup(doc.documentElement, { finalParagraphAfterTable: true });
        return serializer.serializeToString(doc);
      };
      if (!boundStoryFormattingMatches(formatted(a), formatted(b))) return false;
      // A text box is a separate story. The host paragraph's formatting
      // comparison cannot see the inner paragraphs' own properties.
      const originals = boxes(a);
      const candidates = boxes(b);
      if (originals.length !== candidates.length || originals.some((xml, index) =>
        projectedStoryContent(xml, 'accept') !== projectedStoryContent(candidates[index]!, 'accept') ||
        !boundStoryFormattingMatches(xml, candidates[index]!))) return false;
    }
  }
  return true;
}

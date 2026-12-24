import { XMLSerializer } from '@xmldom/xmldom';
import {
  DocxArchive,
  OOXML,
  auditSectPr,
  collectStrictFieldStructureIssues,
  parseXml,
  type FieldStructureIssue,
  type SectPrAuditIssue,
  type SectPrBinding,
} from '@usejunior/docx-core';
import type {
  AncillaryBindingLocator,
  AncillaryFieldEvidence,
  AncillaryFieldInstructionKind,
  AncillaryFieldLocator,
  AncillaryFieldRangeEvidence,
  AncillarySelectedBindingSummary,
  AncillaryStorySafetyIssue,
  AncillaryStorySummary,
} from '../compare-types.js';
import {
  canonicalNode,
  classifyFieldInstruction,
  type SupportedComplexField,
} from './opaquePassthrough.js';
import { isReservedNoteEntry } from './reservedNoteEntry.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { ComparisonError, rethrowIfAborting } from '../errors.js';
import { compareCodeUnits } from '@usejunior/docx-core';
import { appendAll, isUnattributedXmlParseError, XmlPartParseError } from '@usejunior/docx-core';

const serializer = new XMLSerializer();
const NOTE_PARTS = [
  {
    path: 'word/footnotes.xml' as const,
    root: 'footnotes',
    entry: 'footnote',
    storyKind: 'footnote' as const,
  },
  {
    path: 'word/endnotes.xml' as const,
    root: 'endnotes',
    entry: 'endnote',
    storyKind: 'endnote' as const,
  },
] as const;
const IGNORED_STRICT_ISSUES = new Set([
  'TEXT_INSIDE_DELETION',
  'INSTRUCTION_TEXT_INSIDE_DELETION',
  'DELETED_TEXT_OUTSIDE_DELETION',
]);

export class AncillaryStorySafetyError extends ComparisonError {
  readonly issues: AncillaryStorySafetyIssue[];

  constructor(issues: AncillaryStorySafetyIssue[], cause?: unknown) {
    // The per-issue codes stay in `issues`; the error as a whole is the
    // ancillary-story gate refusing to publish.
    super(`Ancillary story safety check failed with ${issues.length} issue(s)`, {
      code: 'ANCILLARY_STORY_UNSAFE',
      family: 'ComparisonProofFailure',
      cause,
    });
    this.name = 'AncillaryStorySafetyError';
    this.issues = issues;
  }
}

export interface AncillaryNoteMergeResult {
  mergedIds: ReadonlySet<string>;
  createdPart: boolean;
}

export interface AncillaryFieldSafetyInput {
  resultArchive: DocxArchive;
  baseArchive: DocxArchive;
  mergeSourceArchive: DocxArchive;
  baseSide: 'original' | 'revised';
  mergeSourceSide: 'original' | 'revised';
  noteMergeResults: ReadonlyMap<'footnote' | 'endnote', AncillaryNoteMergeResult>;
  /** Final note ID to its pre-normalization assembly ID. */
  noteReferenceSourceIds?: ReadonlyMap<'footnote' | 'endnote', ReadonlyMap<string, string>>;
  /** Final note IDs whose bodies were marked as an inserted or deleted note. */
  noteLifecycleMarks?: ReadonlyMap<'footnote' | 'endnote', ReadonlyMap<string, 'inserted' | 'deleted'>>;
  /**
   * Pre-normalization IDs of base-side definitions that carry an in-place
   * definition comparison, each mapped to its merge-source counterpart's ID.
   */
  reconciledNotePairs?: ReadonlyMap<'footnote' | 'endnote', ReadonlyMap<string, string>>;
  /**
   * Final package part path to the merge-source part it was copied from, for
   * every part the assembly imported from the merge source. A part copied
   * aside to dodge a name collision (`word/footer2_merged1.xml`) has no
   * same-named part in either input, so its source can only be found through
   * the import (#1797).
   */
  importedPartSources?: ReadonlyMap<string, string>;
}

interface InternalFieldRange {
  locator: AncillaryFieldLocator;
  instructionKind: AncillaryFieldInstructionKind;
  canonical: string;
}

interface NoteEntry {
  id: string;
  element: Element;
}

interface NotePartInspection {
  entries: NoteEntry[];
  issues: AncillaryStorySafetyIssue[];
}

function packageLocator(path: string): AncillaryStorySafetyIssue['locator'] {
  return { locatorType: 'package_part', normalizedPartPath: path };
}

function bindingLocator(issue: SectPrAuditIssue): AncillaryStorySafetyIssue['locator'] {
  if (issue.sectionOrdinal === undefined || !issue.kind || !issue.role) {
    return packageLocator(
      issue.type === 'sectpr_duplicate_relationship_id'
        ? 'word/_rels/document.xml.rels'
        : 'word/document.xml',
    );
  }
  return {
    locatorType: 'section_binding',
    sectionOrdinal: issue.sectionOrdinal,
    kind: issue.kind,
    role: issue.role,
    normalizedPartPath: issue.targetPath,
  };
}

function bindingSummary(binding: SectPrBinding): AncillarySelectedBindingSummary {
  return {
    sectionOrdinal: binding.sectionOrdinal,
    kind: binding.kind,
    role: binding.role,
    relationshipId: binding.rid,
    normalizedPartPath: binding.targetPath,
  };
}

function publicBindingLocator(binding: SectPrBinding): AncillaryBindingLocator {
  return {
    locatorType: 'section_binding',
    sectionOrdinal: binding.sectionOrdinal,
    kind: binding.kind,
    role: binding.role,
    normalizedPartPath: binding.targetPath,
  };
}

export function canonicalNoteId(value: string): string | undefined {
  const collapsed = value
    .replace(/[ \t\r\n]+/gu, ' ')
    .replace(/^ | $/gu, '');
  if (!/^[+-]?\d+$/u.test(collapsed)) return undefined;
  try {
    return BigInt(collapsed).toString();
  } catch {
    return undefined;
  }
}

function inspectNotePart(
  xml: string,
  path: typeof NOTE_PARTS[number]['path'],
  rootName: string,
  entryName: string,
  sourceSide?: 'original' | 'revised',
): NotePartInspection {
  const root = parseXml(xml).documentElement;
  if (root.namespaceURI !== OOXML.W_NS || root.localName !== rootName) {
    throw new Error(`Expected WordprocessingML ${rootName} root`);
  }
  const entries: NoteEntry[] = [];
  const issues: AncillaryStorySafetyIssue[] = [];
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (let child = root.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 1) continue;
    const element = child as Element;
    if (element.namespaceURI !== OOXML.W_NS || element.localName !== entryName) continue;
    const lexicalId = element.getAttributeNS(OOXML.W_NS, 'id') ??
      element.getAttribute('w:id') ??
      '';
    const id = canonicalNoteId(lexicalId);
    if (id === undefined) {
      issues.push({
        category: 'canonical_evidence',
        code: 'INVALID_NOTE_ENTRY_ID',
        detail: `${path} contains invalid direct entry id '${lexicalId || '(missing)'}'`,
        locator: {
          locatorType: 'note_entry',
          normalizedPartPath: path,
          entryId: lexicalId,
          sourceSide,
        },
      });
      continue;
    }
    if (seen.has(id)) duplicates.add(id);
    else seen.add(id);
    entries.push({ id, element });
  }
  appendAll(issues, [...duplicates].sort((a, b) => {
    const left = BigInt(a);
    const right = BigInt(b);
    return left < right ? -1 : left > right ? 1 : 0;
  }).map((entryId): AncillaryStorySafetyIssue => ({
      category: 'canonical_evidence',
      code: 'DUPLICATE_NOTE_ENTRY_ID',
      detail: `${path} contains numerically duplicate direct entry id '${entryId}'`,
      locator: {
        locatorType: 'note_entry',
        normalizedPartPath: path,
        entryId,
        sourceSide,
      },
    })));
  return { entries, issues };
}

function strictIssues(
  xml: string,
  label: string,
  locator: AncillaryStorySafetyIssue['locator'],
): AncillaryStorySafetyIssue[] {
  try {
    return collectStrictFieldStructureIssues([{ label, xml }])
      .filter((issue) => !IGNORED_STRICT_ISSUES.has(issue.code))
      .map((issue: FieldStructureIssue) => ({
        category: 'strict_field_structure',
        code: issue.code,
        detail: issue.message,
        locator,
      }));
  } catch (error) {
    rethrowIfAborting(error);
    return [{
      category: 'strict_field_structure',
      code: 'STORY_XML_INVALID',
      detail: error instanceof Error ? error.message : String(error),
      locator,
    }];
  }
}

function directParagraphChild(paragraph: Element, element: Element): Element | null {
  let current: Element | null = element;
  while (current && current.parentNode !== paragraph) {
    const parent: Node | null = current.parentNode;
    current = parent?.nodeType === 1 ? parent as Element : null;
  }
  return current;
}

function fieldCharType(element: Element): string | null {
  return element.getAttributeNS(OOXML.W_NS, 'fldCharType') ??
    element.getAttribute('w:fldCharType');
}

/**
 * Whether the element is a simple field (`w:fldSimple`) that neither holds nor
 * is part of another field. It counts like a complex field: the redline writes
 * a changed simple field in the complex form (#2089).
 */
function isWholeSimpleField(element: Element): boolean {
  if (element.namespaceURI !== OOXML.W_NS || element.localName !== 'fldSimple') return false;
  if (['fldSimple', 'fldChar'].some((name) => element.getElementsByTagNameNS(OOXML.W_NS, name).length > 0)) return false;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.namespaceURI === OOXML.W_NS && parent.localName === 'fldSimple') return false;
  }
  return true;
}

function inventoryEligibleFields(
  xml: string,
  normalizedPartPath: string,
  entryId: string | undefined,
  allowedKinds: ReadonlySet<SupportedComplexField>,
  canonicalForm: 'subtree' | 'projection' = 'subtree',
): InternalFieldRange[] {
  const document = parseXml(xml);
  const paragraphs = Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'p'));
  const inventory: InternalFieldRange[] = [];

  for (const [paragraphOrdinal, paragraph] of paragraphs.entries()) {
    const stack: Array<{
      beginChild: Element | null;
      instruction: string[];
      separated: boolean;
      nestedInParent: boolean;
      containsNested: boolean;
    }> = [];
    const completed: Array<{
      beginChild: Element;
      endChild: Element;
      instruction: string;
    }> = [];

    const scan = (node: Element): void => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1) continue;
        const element = child as Element;
        if (element.namespaceURI === OOXML.W_NS && element.localName === 'fldChar') {
          const type = fieldCharType(element);
          if (type === 'begin') {
            if (stack.length > 0) stack[stack.length - 1]!.containsNested = true;
            stack.push({
              beginChild: directParagraphChild(paragraph, element),
              instruction: [],
              separated: false,
              nestedInParent: stack.length > 0,
              containsNested: false,
            });
          } else if (type === 'separate' && stack.length > 0) {
            stack[stack.length - 1]!.separated = true;
          } else if (type === 'end' && stack.length > 0) {
            const field = stack.pop()!;
            const endChild = directParagraphChild(paragraph, element);
            if (
              field.beginChild &&
              endChild &&
              !field.nestedInParent &&
              !field.containsNested
            ) {
              completed.push({
                beginChild: field.beginChild,
                endChild,
                instruction: field.instruction.join(''),
              });
            }
          }
        } else if (
          element.namespaceURI === OOXML.W_NS &&
          (element.localName === 'instrText' || element.localName === 'delInstrText') &&
          stack.length > 0 &&
          !stack[stack.length - 1]!.separated
        ) {
          stack[stack.length - 1]!.instruction.push(element.textContent ?? '');
        } else if (stack.length === 0 && isWholeSimpleField(element)) {
          const own = directParagraphChild(paragraph, element)!; // `scan` only visits what the paragraph holds.
          completed.push({ beginChild: own, endChild: own, instruction: element.getAttributeNS(OOXML.W_NS, 'instr') ?? '' });
        }
        scan(element);
      }
    };
    scan(paragraph);

    const paragraphChildren = Array.from(paragraph.childNodes)
      .filter((node): node is Element => node.nodeType === 1);
    let eligibleFieldOrdinal = 0;
    for (const field of completed) {
      const instructionKind = classifyFieldInstruction(field.instruction);
      if (!instructionKind || !allowedKinds.has(instructionKind)) continue;
      const start = paragraphChildren.indexOf(field.beginChild);
      const end = paragraphChildren.indexOf(field.endChild);
      if (start < 0 || end < start) continue;
      const slice = paragraphChildren.slice(start, end + 1);
      // A projection of a definition compared in place may split one source
      // run where a word changed; it must keep the instruction and result.
      const canonical = canonicalForm === 'subtree'
        ? slice.map(canonicalNode).join('')
        : JSON.stringify([
          field.instruction.trim().replace(/\s+/gu, ' '),
          slice.flatMap((child) => [
            ...(child.namespaceURI === OOXML.W_NS && child.localName === 't' ? [child] : []),
            ...Array.from(child.getElementsByTagNameNS(OOXML.W_NS, 't')),
          ]).map((text) => text.textContent ?? '').join(''),
        ]);
      inventory.push({
        locator: {
          locatorType: 'field_range',
          normalizedPartPath,
          entryId,
          paragraphOrdinal,
          eligibleFieldOrdinal,
          instructionKind,
        },
        instructionKind,
        canonical,
      });
      eligibleFieldOrdinal++;
    }
  }
  return inventory;
}

function locatorKey(locator: AncillaryFieldLocator): string {
  return JSON.stringify([
    locator.normalizedPartPath,
    locator.entryId ?? null,
    locator.paragraphOrdinal,
    locator.eligibleFieldOrdinal,
  ]);
}

function compareInventories(
  source: InternalFieldRange[],
  final: InternalFieldRange[],
  sourceSide: 'original' | 'revised',
  provenance: 'base' | 'imported',
): { issues: AncillaryStorySafetyIssue[]; ranges: AncillaryFieldRangeEvidence[] } {
  const issues: AncillaryStorySafetyIssue[] = [];
  const ranges: AncillaryFieldRangeEvidence[] = [];
  const sourceKeys = new Set(source.map((item) => locatorKey(item.locator)));

  for (const item of source) {
    const key = locatorKey(item.locator);
    const counterpart = final.find((candidate) => locatorKey(candidate.locator) === key);
    if (!counterpart) {
      issues.push({
        category: 'canonical_evidence',
        code: 'FIELD_RANGE_MISSING',
        detail: 'Eligible source field range is missing from the final package',
        locator: item.locator,
      });
      continue;
    }
    if (counterpart.instructionKind !== item.instructionKind) {
      issues.push({
        category: 'canonical_evidence',
        code: 'FIELD_RANGE_KIND_MISMATCH',
        detail: `Eligible field instruction changed from ${item.instructionKind} to ${counterpart.instructionKind}`,
        locator: item.locator,
      });
      continue;
    }
    if (counterpart.canonical !== item.canonical) {
      issues.push({
        category: 'canonical_evidence',
        code: 'FIELD_RANGE_CANONICAL_MISMATCH',
        detail: 'Final field range differs from its source canonical subtree range',
        locator: item.locator,
      });
      continue;
    }
    ranges.push({
      locator: item.locator,
      instructionKind: item.instructionKind,
      sourceSide,
      provenance,
      canonicalMatch: true,
    });
  }

  for (const item of final) {
    if (sourceKeys.has(locatorKey(item.locator))) continue;
    issues.push({
      category: 'canonical_evidence',
      code: 'FIELD_RANGE_EXTRA',
      detail: 'Final package contains an eligible field range absent from its source story',
      locator: item.locator,
    });
  }

  return { issues, ranges: issues.length === 0 ? ranges : [] };
}

function entryMap(entries: NoteEntry[]): Map<string, Element> {
  return new Map(entries.map((entry) => [entry.id, entry.element]));
}

/** Ids of the notes of one kind cited in the main story or in a note. A part that does not parse adds none. */
async function citedNoteIds(archive: DocxArchive, kind: 'footnote' | 'endnote'): Promise<Set<string>> {
  const cited = new Set<string>();
  for (const path of ['word/document.xml', ...NOTE_PARTS.map((note) => note.path)]) {
    const xml = await archive.getFile(path);
    if (!xml?.includes(`${kind}Reference`)) continue;
    let story: Document;
    try { story = parseXml(xml); } catch (error) { rethrowIfAborting(error); continue; }
    for (const citation of Array.from(story.getElementsByTagNameNS(OOXML.W_NS, `${kind}Reference`))) {
      const id = canonicalNoteId(citation.getAttributeNS(OOXML.W_NS, 'id') ?? '');
      if (id !== undefined) cited.add(id);
    }
  }
  return cited;
}

/**
 * Citations of an input that lead to no note of its own: the entry is reserved
 * or missing. They have no text to lose. An unreadable part vouches for none.
 */
async function citationsWithoutNote(archive: DocxArchive, note: typeof NOTE_PARTS[number]): Promise<Set<string>> {
  const xml = await archive.getFile(note.path);
  let entries: Map<string, Element>;
  try {
    entries = entryMap(xml === null ? [] : inspectNotePart(xml, note.path, note.root, note.entry).entries);
  } catch (error) {
    rethrowIfAborting(error);
    return new Set();
  }
  return new Set([...await citedNoteIds(archive, note.storyKind)].filter((id) => {
    const entry = entries.get(id);
    return !entry || isReservedNoteEntry(entry);
  }));
}

/**
 * Validate and inventory ancillary stories at the final package boundary.
 *
 * Header/footer structure follows the existing section binding audit. Complex
 * field citations cover structural validation and instruction classification;
 * target containment, note isolation, provenance, and canonical preservation
 * are stronger SafeDocX safety policies and metamorphic invariants.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.3
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.44
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.42
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.51
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
 */
async function evaluateAncillaryFieldSafetyUnsafe(
  input: AncillaryFieldSafetyInput,
): Promise<AncillaryFieldEvidence> {
  const issues: AncillaryStorySafetyIssue[] = [];
  const ranges: AncillaryFieldRangeEvidence[] = [];
  const stories: AncillaryStorySummary[] = [];
  const resultDocumentXml = await input.resultArchive.getDocumentXml();
  const resultRelationships = await input.resultArchive.getFile('word/_rels/document.xml.rels');
  const preliminarySectionAudit = auditSectPr(resultDocumentXml, resultRelationships);
  const resultParts = new Map<string, string>();
  for (const targetPath of [...new Set(
    preliminarySectionAudit.bindings.map((binding) => binding.targetPath),
  )].sort()) {
    const xml = await input.resultArchive.getFile(targetPath);
    if (xml !== null) resultParts.set(targetPath, xml);
  }
  const sectionAudit = auditSectPr(resultDocumentXml, resultRelationships, resultParts);

  for (const issue of sectionAudit.issues) {
    issues.push({
      category: 'binding_resolution',
      code: issue.type,
      detail: issue.message,
      locator: bindingLocator(issue),
    });
  }
  if (issues.length > 0) throw new AncillaryStorySafetyError(issues);

  const bindings = sectionAudit.bindings.map(bindingSummary);
  const bindingsByTarget = new Map<string, SectPrBinding[]>();
  for (const binding of sectionAudit.bindings) {
    const list = bindingsByTarget.get(binding.targetPath);
    if (list) list.push(binding);
    else bindingsByTarget.set(binding.targetPath, [binding]);
  }

  for (const [targetPath, targetBindings] of [...bindingsByTarget].sort(([a], [b]) => compareCodeUnits(a, b))) {
    const finalXml = resultParts.get(targetPath)!;
    // A part the assembly imported is held to the merge-source part it was
    // copied from, wherever it landed; any other part is found by its name.
    const importedFrom = input.importedPartSources?.get(targetPath);
    const baseXml = importedFrom === undefined
      ? await input.baseArchive.getFile(targetPath)
      : null;
    const importedXml = baseXml === null
      ? await input.mergeSourceArchive.getFile(importedFrom ?? targetPath)
      : null;
    const sourceXml = baseXml ?? importedXml;
    const provenance = baseXml === null ? 'imported' as const : 'base' as const;
    const sourceSide = provenance === 'base' ? input.baseSide : input.mergeSourceSide;
    const locator = {
      locatorType: 'header_footer_story' as const,
      normalizedPartPath: targetPath,
      selectingBindings: targetBindings.map(publicBindingLocator),
    };
    const storyStrictIssues = strictIssues(finalXml, targetPath, locator);
    appendAll(issues, storyStrictIssues);
    if (storyStrictIssues.length > 0) continue;
    if (sourceXml === null) {
      issues.push({
        category: 'canonical_evidence',
        code: 'FIELD_RANGE_MISSING',
        detail: importedFrom === undefined
          ? `Selected source story '${targetPath}' is absent from both assembly sources`
          : `Selected story '${targetPath}' was imported from '${importedFrom}', which the ${input.mergeSourceSide} document does not hold`,
        locator,
      });
      continue;
    }
    const allowed = new Set<SupportedComplexField>(['PAGE', 'NUMPAGES']);
    const comparison = compareInventories(
      inventoryEligibleFields(sourceXml, targetPath, undefined, allowed),
      inventoryEligibleFields(finalXml, targetPath, undefined, allowed),
      sourceSide,
      provenance,
    );
    appendAll(issues, comparison.issues);
    appendAll(ranges, comparison.ranges);
    stories.push({
      storyKind: targetBindings[0]!.kind,
      normalizedPartPath: targetPath,
      selectingBindings: targetBindings.map(publicBindingLocator),
      sourceSide,
      provenance,
      strictFieldStructure: 'passed',
    });
  }

  for (const note of NOTE_PARTS) {
    const noteIssueStart = issues.length;
    const [baseXml, sourceXml, finalXml] = await Promise.all([
      input.baseArchive.getFile(note.path),
      input.mergeSourceArchive.getFile(note.path),
      input.resultArchive.getFile(note.path),
    ]);
    if (finalXml === null) continue;

    const mergeResult = input.noteMergeResults.get(note.storyKind);
    const sourceContributes = Boolean(
      mergeResult?.createdPart || (mergeResult && mergeResult.mergedIds.size > 0),
    );
    let baseInspection: NotePartInspection = { entries: [], issues: [] };
    let sourceInspection: NotePartInspection = { entries: [], issues: [] };
    let finalInspection: NotePartInspection;
    try {
      if (baseXml !== null) {
        baseInspection = inspectNotePart(
          baseXml,
          note.path,
          note.root,
          note.entry,
          input.baseSide,
        );
        appendAll(issues, baseInspection.issues);
      }
      if (sourceContributes && sourceXml !== null) {
        sourceInspection = inspectNotePart(
          sourceXml,
          note.path,
          note.root,
          note.entry,
          input.mergeSourceSide,
        );
        appendAll(issues, sourceInspection.issues);
      }
      finalInspection = inspectNotePart(finalXml, note.path, note.root, note.entry);
      appendAll(issues, finalInspection.issues);
    } catch (error) {
      issues.push({
        category: 'strict_field_structure',
        code: 'NOTE_PART_XML_INVALID',
        detail: error instanceof Error ? error.message : String(error),
        locator: packageLocator(note.path),
      });
      continue;
    }

    // A citation that leads to a reserved entry shows that entry in place of the
    // text of a note (ECMA-376 Part 1, ST_FtnEdn), so the text would be lost.
    const reservedIds = new Set(finalInspection.entries.filter(({ element }) => isReservedNoteEntry(element)).map(({ id }) => id));
    const citedReserved = reservedIds.size === 0 ? []
      : [...await citedNoteIds(input.resultArchive, note.storyKind)].filter((id) => reservedIds.has(id));
    if (citedReserved.length > 0) {
      const inherited = new Set([
        ...await citationsWithoutNote(input.baseArchive, note),
        ...await citationsWithoutNote(input.mergeSourceArchive, note),
      ]);
      for (const entryId of citedReserved.filter((id) => !inherited.has(id))) {
        issues.push({
          category: 'canonical_evidence',
          code: 'NOTE_REFERENCE_IDENTITY_UNSAFE',
          detail: `A ${note.storyKind} citation leads to the reserved entry '${entryId}' instead of a note`,
          locator: { locatorType: 'note_entry', normalizedPartPath: note.path, entryId },
        });
      }
    }

    if (issues.length > noteIssueStart) continue;

    const finalEntries = finalInspection.entries;
    const baseEntries = entryMap(baseInspection.entries);
    const sourceEntries = entryMap(sourceInspection.entries);
    const canonicalMergedIds = new Set(
      [...(mergeResult?.mergedIds ?? [])]
        .map(canonicalNoteId)
        .filter((id): id is string => id !== undefined),
    );
    const allowed = new Set<SupportedComplexField>(['REF', 'PAGEREF']);
    let counterpartEntries: Map<string, Element> | undefined;

    for (const entry of finalEntries) {
      const sourceId = input.noteReferenceSourceIds?.get(note.storyKind)?.get(entry.id) ?? entry.id;
      const provenance = baseEntries.has(sourceId) ? 'base' : 'imported';
      const sourceSide = provenance === 'base' ? input.baseSide : input.mergeSourceSide;
      const sourceEntry = provenance === 'base'
        ? baseEntries.get(sourceId)
        : sourceEntries.get(sourceId);
      const locator = {
        locatorType: 'note_entry' as const,
        normalizedPartPath: note.path,
        entryId: entry.id,
      };
      const entryStrictIssues = strictIssues(
        serializer.serializeToString(entry.element),
        `${note.path}:${entry.id}`,
        locator,
      );
      appendAll(issues, entryStrictIssues);
      if (entryStrictIssues.length > 0) continue;
      if (
        !sourceEntry ||
        (provenance === 'imported' && !canonicalMergedIds.has(sourceId) && !mergeResult?.createdPart)
      ) {
        issues.push({
          category: 'canonical_evidence',
          code: 'NOTE_ENTRY_PROVENANCE_MISSING',
          detail: `Final note entry '${entry.id}' has no assembly source provenance`,
          locator,
        });
        continue;
      }
      // A definition compared in place holds both sides' content as tracked
      // changes (#1389). Each side's fields must survive in that side's
      // projection: Accept against the base definition, Reject against its
      // merge-source counterpart.
      const counterpartId = provenance === 'base'
        ? input.reconciledNotePairs?.get(note.storyKind)?.get(sourceId)
        : undefined;
      if (counterpartId !== undefined && counterpartEntries === undefined) {
        counterpartEntries = sourceXml === null
          ? new Map()
          : entryMap(inspectNotePart(sourceXml, note.path, note.root, note.entry, input.mergeSourceSide).entries);
      }
      const counterpartEntry = counterpartId === undefined ? undefined : counterpartEntries?.get(counterpartId);
      if (counterpartId !== undefined) {
        const baseProject = input.baseSide === 'revised' ? acceptAllChanges : rejectAllChanges;
        const sourceProject = input.baseSide === 'revised' ? rejectAllChanges : acceptAllChanges;
        const finalXml = serializer.serializeToString(entry.element);
        const sideComparisons = [
          compareInventories(
            inventoryEligibleFields(baseProject(serializer.serializeToString(sourceEntry)), note.path, entry.id, allowed, 'projection'),
            inventoryEligibleFields(baseProject(finalXml), note.path, entry.id, allowed, 'projection'),
            input.baseSide,
            'base',
          ),
          counterpartEntry
            ? compareInventories(
              inventoryEligibleFields(sourceProject(serializer.serializeToString(counterpartEntry)), note.path, entry.id, allowed, 'projection'),
              inventoryEligibleFields(sourceProject(finalXml), note.path, entry.id, allowed, 'projection'),
              input.mergeSourceSide,
              'imported',
            )
            : {
              issues: [{
                category: 'canonical_evidence' as const,
                code: 'NOTE_ENTRY_PROVENANCE_MISSING',
                detail: `Compared note entry '${entry.id}' has no ${input.mergeSourceSide} counterpart '${counterpartId}'`,
                locator,
              }],
              ranges: [],
            },
        ];
        for (const comparison of sideComparisons) {
          appendAll(issues, comparison.issues);
          appendAll(ranges, comparison.ranges);
        }
        stories.push({
          storyKind: note.storyKind,
          normalizedPartPath: note.path,
          entryId: entry.id,
          sourceSide,
          provenance,
          strictFieldStructure: 'passed',
        });
        continue;
      }
      // A note added or removed by the comparison carries lifecycle revision
      // marks on every run (#1388). Compare it as the projection that keeps
      // its anchor sees it: Accept for an inserted note, Reject for a deleted
      // one. Every other entry is compared as emitted.
      const lifecycle = input.noteLifecycleMarks?.get(note.storyKind)?.get(entry.id);
      const project = lifecycle === 'inserted' ? acceptAllChanges
        : lifecycle === 'deleted' ? rejectAllChanges
          : (xml: string) => xml;
      const sourceEntryXml = project(serializer.serializeToString(sourceEntry));
      const finalEntryXml = project(serializer.serializeToString(entry.element));
      const comparison = compareInventories(
        inventoryEligibleFields(sourceEntryXml, note.path, entry.id, allowed),
        inventoryEligibleFields(finalEntryXml, note.path, entry.id, allowed),
        sourceSide,
        provenance,
      );
      appendAll(issues, comparison.issues);
      appendAll(ranges, comparison.ranges);
      stories.push({
        storyKind: note.storyKind,
        normalizedPartPath: note.path,
        entryId: entry.id,
        sourceSide,
        provenance,
        strictFieldStructure: 'passed',
      });
    }
  }

  if (issues.length > 0) throw new AncillaryStorySafetyError(issues);
  return {
    status: 'passed',
    selectedBindings: bindings,
    stories,
    ranges,
  };
}

export async function evaluateAncillaryFieldSafety(
  input: AncillaryFieldSafetyInput,
): Promise<AncillaryFieldEvidence> {
  try {
    return await evaluateAncillaryFieldSafetyUnsafe(input);
  } catch (error) {
    // Only XML that does not parse is a safety refusal. Its own refusals, a
    // refused input and any other error (a defect) propagate as they are.
    if (!(error instanceof XmlPartParseError) && !isUnattributedXmlParseError(error)) throw error;
    throw new AncillaryStorySafetyError([{
      category: 'strict_field_structure',
      code: 'ANCILLARY_PACKAGE_XML_INVALID',
      detail: error instanceof Error ? error.message : String(error),
      locator: packageLocator('word/document.xml'),
    }], error);
  }
}

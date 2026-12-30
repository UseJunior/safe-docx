import { appendAll, compareCodeUnits, DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import type { UnrepresentedChange, UnrepresentedChangeKind, UnrepresentedNumberingChange } from '../compare-types.js';
import { sectionIndexOf } from './picturePayload.js';
import {
  SLOTS,
  canonical,
  children,
  mainStoryRelatedPartPath,
  propertiesDiffer,
  wChild,
} from './styleDefinitionRevisions.js';

const W = OOXML.W_NS;
const NUMBERING_RELATIONSHIP_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering';

/** CT_Lvl children before `w:pPr`, in schema order. */
const LEVEL_ELEMENT_ORDER = [
  'start', 'numFmt', 'lvlRestart', 'pStyle', 'isLgl', 'suff', 'lvlText', 'lvlPicBulletId', 'legacy', 'lvlJc',
];

/**
 * CT_AbstractNum children that redirect a definition to another one. `nsid`,
 * `multiLevelType`, `tmpl` and `name` identify a definition or describe it to
 * an editing application; they do not change a rendered label or indent.
 */
const ABSTRACT_ELEMENT_ORDER = ['styleLink', 'numStyleLink'];

/** Elements of `parent` named `localName`, keyed by `attribute`; a duplicated key maps to null. */
export function keyed(parent: Element, localName: string, attribute: string): Map<string, Element | null> {
  const map = new Map<string, Element | null>();
  for (const child of children(parent)) {
    if (child.namespaceURI !== W || child.localName !== localName) continue;
    const key = (child.getAttributeNS(W, attribute) ?? '').trim();
    map.set(key, map.has(key) ? null : child);
  }
  return map;
}

/**
 * Pair the revised (output) abstract definitions with the original ones,
 * keyed output id -> original id. `w:nsid` is the identity Word keeps for a
 * list while it renumbers `w:abstractNumId`, so two definitions with the
 * same `w:nsid` (unique on each side) are the same list whatever their ids.
 * A definition without one is paired by `w:abstractNumId` with an original
 * definition that has none either. Anything else (a duplicated id or
 * `w:nsid`, an `w:nsid` the other document does not hold) stays unpaired:
 * its levels are not compared, and an instance that binds it is listed as a
 * changed binding.
 */
export function pairAbstractDefinitions(
  originalAbstracts: Map<string, Element | null>,
  comparedAbstracts: Map<string, Element | null>,
): Map<string, string> {
  const byNsid = (abstracts: Map<string, Element | null>) => {
    const map = new Map<string, string | null>();
    for (const [id, abstract] of abstracts) {
      const nsid = abstract ? childValue(abstract, 'nsid')?.toUpperCase() : undefined;
      if (!nsid) continue;
      map.set(nsid, map.has(nsid) ? null : id);
    }
    return map;
  };
  const originalByNsid = byNsid(originalAbstracts);
  const comparedByNsid = byNsid(comparedAbstracts);
  const pairs = new Map<string, string>();
  for (const [id, abstract] of comparedAbstracts) {
    if (!abstract) continue;
    const nsid = childValue(abstract, 'nsid')?.toUpperCase();
    if (nsid) {
      const originalId = originalByNsid.get(nsid);
      if (comparedByNsid.get(nsid) === id && originalId && originalAbstracts.get(originalId)) pairs.set(id, originalId);
      continue;
    }
    const original = originalAbstracts.get(id);
    if (original && !childValue(original, 'nsid')) pairs.set(id, id);
  }
  return pairs;
}

/** Canonical form of every `localName` child of `parent` whose `attribute` is `key`, in order. */
function canonicalKeyed(parent: Element, localName: string, attribute: string, key: string): string {
  return children(parent)
    .filter((child) => child.namespaceURI === W && child.localName === localName &&
      (child.getAttributeNS(W, attribute) ?? '').trim() === key)
    .map(canonicalElement).join('');
}

/** Order- and prefix-insensitive form of one element (its attributes and content). */
function canonicalElement(element: Element | undefined): string {
  if (!element) return '';
  const holder = element.ownerDocument!.createElementNS(W, 'w:holder');
  holder.appendChild(element.cloneNode(true));
  return canonical(holder, '');
}

/** The value of a `w:val` child, or undefined. */
export function childValue(parent: Element, localName: string): string | undefined {
  const child = wChild(parent, localName);
  return child ? (child.getAttributeNS(W, 'val') ?? '').trim() : undefined;
}

interface Finding {
  kind: UnrepresentedChangeKind;
  detail: Omit<UnrepresentedNumberingChange, 'partPath'>;
}

/** The names of the children in which two paired levels differ, in schema order, extension children last. */
function compareLevels(originalLevel: Element, comparedLevel: Element): string[] {
  const differing: string[] = [];
  const known = new Set([...LEVEL_ELEMENT_ORDER, 'pPr', 'rPr']);
  const extra = new Set<string>();
  for (const level of [originalLevel, comparedLevel]) {
    for (const child of children(level)) {
      if (child.namespaceURI !== W || !known.has(child.localName)) extra.add(`${child.namespaceURI ?? ''}|${child.localName}`);
    }
  }
  for (const name of LEVEL_ELEMENT_ORDER) {
    if (canonicalElement(wChild(originalLevel, name)) !== canonicalElement(wChild(comparedLevel, name))) {
      differing.push(`w:${name}`);
    }
  }
  for (const slot of SLOTS) {
    if (propertiesDiffer(wChild(originalLevel, slot.container), wChild(comparedLevel, slot.container), slot)) {
      differing.push(`w:${slot.container}`);
    }
  }
  // Extension or unknown children: compared by name, listed by local name.
  for (const key of [...extra].sort()) {
    const [namespace, localName] = key.split('|') as [string, string];
    const pick = (level: Element) => children(level)
      .filter((child) => (child.namespaceURI ?? '') === namespace && child.localName === localName)
      .map(canonicalElement).join('');
    if (pick(originalLevel) !== pick(comparedLevel)) differing.push(localName);
  }
  return differing;
}

/** Compare the levels two paired level holders (an abstract definition, a level override) define. */
function compareLevelSets(
  originalHolder: Element,
  comparedHolder: Element,
  report: (kind: UnrepresentedChangeKind, ilvl: string | undefined, elements: string[]) => void,
): void {
  const originalLevels = keyed(originalHolder, 'lvl', 'ilvl');
  const comparedLevels = keyed(comparedHolder, 'lvl', 'ilvl');
  const ilvls = [...new Set([...originalLevels.keys(), ...comparedLevels.keys()])]
    .sort((a, b) => Number(a) - Number(b) || compareCodeUnits(a, b));
  for (const ilvl of ilvls) {
    const originalLevel = originalLevels.get(ilvl);
    const comparedLevel = comparedLevels.get(ilvl);
    if (originalLevel === undefined) {
      report('added', ilvl, ['w:lvl']);
      continue;
    }
    if (comparedLevel === undefined) {
      report('removed', ilvl, ['w:lvl']);
      continue;
    }
    if (originalLevel === null || comparedLevel === null) {
      // A duplicated level cannot be paired reliably.
      if (canonicalKeyed(originalHolder, 'lvl', 'ilvl', ilvl) !== canonicalKeyed(comparedHolder, 'lvl', 'ilvl', ilvl)) {
        report('changed', ilvl, ['w:lvl']);
      }
      continue;
    }
    const differing = compareLevels(originalLevel, comparedLevel);
    if (differing.length > 0) report('changed', ilvl, differing);
  }
}

/**
 * Locate a finding at the first body paragraph that applies one of its
 * instances directly (section 0 when none does).
 */
function numberingFindingLocator(
  nums: ReadonlyMap<string, Element | null>,
  documentXml: string,
): (detail: Finding['detail']) => number {
  const instancesOf = (detail: Finding['detail']): Set<string> => {
    if (detail.definition === 'num') return new Set([detail.numId!]);
    const ids = new Set<string>();
    for (const [numId, num] of nums) {
      if (num && childValue(num, 'abstractNumId') === detail.abstractNumId) ids.add(numId);
    }
    return ids;
  };
  const paragraphs = Array.from(parseXml(documentXml).getElementsByTagNameNS(W, 'numId'))
    .filter((numId) => {
      const numPr = numId.parentNode as Element | null;
      return numPr?.localName === 'numPr' && (numPr.parentNode as Element | null)?.localName === 'pPr' &&
        (numPr.parentNode!.parentNode as Element | null)?.localName === 'p';
    });
  return (detail) => {
    const instances = instancesOf(detail);
    const first = paragraphs.find((numId) => instances.has((numId.getAttributeNS(W, 'val') ?? '').trim()));
    return first ? sectionIndexOf(first.parentNode!.parentNode!.parentNode as Element) : 0;
  };
}

/**
 * Locate numbering findings again against `document`, for a redline whose
 * body changed after they were found (blocks restored after a reduced
 * comparison). Other changes are returned as they are.
 */
export async function relocateNumberingChanges(
  document: Buffer,
  changes: readonly UnrepresentedChange[],
): Promise<UnrepresentedChange[]> {
  if (!changes.some((change) => change.scope === 'numbering' && change.numbering)) return [...changes];
  const archive = await DocxArchive.load(document);
  const path = await mainStoryRelatedPartPath(archive, NUMBERING_RELATIONSHIP_TYPE);
  const xml = path ? await archive.getFile(path) : null;
  if (xml === null) return [...changes];
  const sectionIndexFor = numberingFindingLocator(keyed(parseXml(xml).documentElement, 'num', 'numId'), await archive.getDocumentXml());
  return changes.map((change) => change.scope === 'numbering' && change.numbering
    ? { ...change, sectionIndex: sectionIndexFor(change.numbering as Finding['detail']) }
    : change);
}

/**
 * List what differs in the numbering definitions of the two documents. The
 * redline is built on the revised package, so its numbering part holds the
 * revised definitions: a numbered paragraph whose list reference is the same
 * on both sides shows the revised indent, number format and label text after
 * Reject All, and this list is what says so.
 *
 * No revision is written into the numbering part. The schema allows a
 * `w:pPrChange` / `w:rPrChange` in a level's `w:pPr` / `w:rPr`, but Word's
 * Reject All ignores both there and keeps the revised value, and LibreOffice
 * crashes on a document that holds one (#2035). A record the revised part
 * already carries is left as it is.
 *
 * Abstract definitions are paired by `w:nsid` (or, for definitions without
 * one, by `w:abstractNumId`; see `pairAbstractDefinitions`), numbering
 * instances by `w:numId`, and levels by `w:ilvl`. Everything that differs in
 * a definition an instance or numbering style uses is returned as an
 * unrepresented `numbering` change. An instance whose binding does not lead
 * to the paired definition (rebound, or bound to a definition that could not
 * be paired) is listed as a changed `w:abstractNumId`, and its level
 * overrides are not compared.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.22
 * @see https://github.com/UseJunior/safe-docx/issues/1644
 * @see https://github.com/UseJunior/safe-docx/issues/2035
 */
export async function listNumberingDefinitionChanges(
  original: Buffer,
  compared: Buffer,
): Promise<UnrepresentedChange[]> {
  const originalArchive = await DocxArchive.load(original);
  const comparedArchive = await DocxArchive.load(compared);
  const originalPath = await mainStoryRelatedPartPath(originalArchive, NUMBERING_RELATIONSHIP_TYPE);
  const comparedPath = await mainStoryRelatedPartPath(comparedArchive, NUMBERING_RELATIONSHIP_TYPE);
  if (!originalPath || !comparedPath) return [];
  const originalXml = await originalArchive.getFile(originalPath);
  const comparedXml = await comparedArchive.getFile(comparedPath);
  if (originalXml === null || comparedXml === null || originalXml === comparedXml) return [];
  const originalRoot = parseXml(originalXml).documentElement;
  const comparedRoot = parseXml(comparedXml).documentElement;
  const isNumbering = (root: Element) => root.namespaceURI === W && root.localName === 'numbering';
  if (!isNumbering(originalRoot) || !isNumbering(comparedRoot)) return [];

  const findings: Finding[] = [];

  const originalAbstracts = keyed(originalRoot, 'abstractNum', 'abstractNumId');
  const comparedAbstracts = keyed(comparedRoot, 'abstractNum', 'abstractNumId');
  const originalNums = keyed(originalRoot, 'num', 'numId');
  const comparedNums = keyed(comparedRoot, 'num', 'numId');
  // An abstract definition is in use when an instance binds it or a numbering
  // style links to it; a difference in an unused definition changes nothing a
  // reader sees, so it is not listed.
  // Every instance counts here, one with a repeated `w:numId` included.
  const used = new Set<string>();
  for (const num of children(comparedRoot)) {
    if (num.namespaceURI !== W || num.localName !== 'num') continue;
    const bound = childValue(num, 'abstractNumId');
    if (bound !== undefined) used.add(bound);
  }
  for (const [abstractNumId, abstract] of comparedAbstracts) {
    if (abstract && wChild(abstract, 'styleLink')) used.add(abstractNumId);
  }
  const pairs = pairAbstractDefinitions(originalAbstracts, comparedAbstracts);

  for (const [comparedId, originalId] of pairs) {
    const originalAbstract = originalAbstracts.get(originalId)!;
    const comparedAbstract = comparedAbstracts.get(comparedId)!;
    const listed = used.has(comparedId);
    const report = (kind: UnrepresentedChangeKind, ilvl: string | undefined, elements: string[]) => {
      if (listed) {
        findings.push({ kind, detail: { definition: 'abstractNum', abstractNumId: comparedId, ...(ilvl === undefined ? {} : { ilvl }), elements } });
      }
    };
    const differing = ABSTRACT_ELEMENT_ORDER.filter((name) =>
      canonicalElement(wChild(originalAbstract, name)) !== canonicalElement(wChild(comparedAbstract, name)))
      .map((name) => `w:${name}`);
    if (differing.length > 0) report('changed', undefined, differing);
    compareLevelSets(originalAbstract, comparedAbstract, report);
  }

  for (const [numId, comparedNum] of comparedNums) {
    const originalNum = originalNums.get(numId);
    if (originalNum === undefined) continue;
    const report = (kind: UnrepresentedChangeKind, ilvl: string | undefined, elements: string[]) =>
      findings.push({ kind, detail: { definition: 'num', numId, ...(ilvl === undefined ? {} : { ilvl }), elements } });
    if (originalNum === null || comparedNum === null) {
      if (canonicalKeyed(originalRoot, 'num', 'numId', numId) !== canonicalKeyed(comparedRoot, 'num', 'numId', numId)) {
        report('changed', undefined, ['w:num']);
      }
      continue;
    }
    // The binding is unchanged when the revised instance binds the
    // definition paired with the one the original instance binds.
    const originalBinding = childValue(originalNum, 'abstractNumId');
    const comparedBinding = childValue(comparedNum, 'abstractNumId');
    if (comparedBinding === undefined || originalBinding === undefined || pairs.get(comparedBinding) !== originalBinding) {
      report('changed', undefined, ['w:abstractNumId']);
      continue;
    }
    const originalOverrides = keyed(originalNum, 'lvlOverride', 'ilvl');
    const comparedOverrides = keyed(comparedNum, 'lvlOverride', 'ilvl');
    const ilvls = [...new Set([...originalOverrides.keys(), ...comparedOverrides.keys()])]
      .sort((a, b) => Number(a) - Number(b) || compareCodeUnits(a, b));
    for (const ilvl of ilvls) {
      const originalOverride = originalOverrides.get(ilvl);
      const comparedOverride = comparedOverrides.get(ilvl);
      if (originalOverride === undefined) {
        report('added', ilvl, ['w:lvlOverride']);
        continue;
      }
      if (comparedOverride === undefined) {
        report('removed', ilvl, ['w:lvlOverride']);
        continue;
      }
      if (originalOverride === null || comparedOverride === null) {
        if (canonicalKeyed(originalNum, 'lvlOverride', 'ilvl', ilvl) !== canonicalKeyed(comparedNum, 'lvlOverride', 'ilvl', ilvl)) {
          report('changed', ilvl, ['w:lvlOverride']);
        }
        continue;
      }
      const elements: string[] = [];
      if (canonicalElement(wChild(originalOverride, 'startOverride')) !== canonicalElement(wChild(comparedOverride, 'startOverride'))) {
        elements.push('w:startOverride');
      }
      const originalLevel = wChild(originalOverride, 'lvl');
      const comparedLevel = wChild(comparedOverride, 'lvl');
      if (!originalLevel !== !comparedLevel) {
        findings.push({ kind: comparedLevel ? 'added' : 'removed', detail: { definition: 'num', numId, ilvl, elements: [...elements, 'w:lvl'] } });
        continue;
      }
      if (originalLevel && comparedLevel) {
        appendAll(elements, compareLevels(originalLevel, comparedLevel));
      }
      if (elements.length > 0) report('changed', ilvl, elements);
    }
  }

  if (findings.length === 0) return [];

  const sectionIndexFor = numberingFindingLocator(comparedNums, await comparedArchive.getDocumentXml());
  return findings.map(({ kind, detail }) => ({
    scope: 'numbering',
    kind,
    sectionIndex: sectionIndexFor(detail),
    numbering: { partPath: comparedPath, ...detail },
  }));
}

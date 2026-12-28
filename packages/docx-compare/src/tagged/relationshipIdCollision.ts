/**
 * Relationship ID Collision Resolution and Import
 *
 * Relationship IDs (`r:id`, `r:embed`, ... — OPC `Relationship/@Id`) are
 * *part-local*: two independently authored documents both number their
 * `word/_rels/document.xml.rels` entries from `rId1`, and the same `rId9`
 * routinely means an image in one document and a header in the other.
 *
 * The comparison output is a clone of one side's package carrying a merged
 * `document.xml` built from *both* sides. Every `r:id` that originated on the
 * non-base side is therefore resolved against the wrong relationship table: it
 * either dangles or, worse, silently resolves to an unrelated part of the wrong
 * type (observed: `w:headerReference` bound to an image relationship).
 *
 * This mirrors the strategy `auxiliaryIdCollision.ts` already established for
 * comment/footnote/endnote `w:id`: renumber one side *before* comparison rather
 * than detect-and-flag, because failing closed would reject any comparison of
 * two independently authored documents — the core use case. Renumbering
 * pre-comparison is what makes it tractable at all: after reconstruction the
 * merged `document.xml` no longer records which side each reference came from,
 * so a colliding id can no longer be attributed to its owner.
 *
 * Two steps, both required:
 *
 * 1. {@link renumberCollidingRelationshipIds} makes the two id spaces disjoint
 *    before anything reads `document.xml`, so a merged reference is never
 *    ambiguous.
 * 2. {@link importReferencedRelationships} runs at package assembly and pulls
 *    every relationship the merged document still references but the base
 *    package lacks, copying target parts (and their own transitive
 *    relationships) and registering content types.
 *
 * IDs that resolve to the same type, target, and mode on both sides are left
 * alone so unchanged references stay byte-stable.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/107 (auxiliary-id precedent)
 * @see https://github.com/UseJunior/safe-docx/issues/582
 */

import { posix } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import { normalizeOpcRelationshipTarget, parseXml } from '@usejunior/docx-core';
import type { DocxArchive } from '@usejunior/docx-core';
import { leadsToPackagePart } from './relationshipTarget.js';
import { storedEntry } from './storedPartPath.js';
import { PayloadFingerprints } from './picturePayload.js';

const serializer = new XMLSerializer();

const PACKAGE_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const OFFICE_VML_NS = 'urn:schemas-microsoft-com:office:office';
const CONTENT_TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const CONTENT_TYPES_PATH = '[Content_Types].xml';
const DOCUMENT_PART = 'word/document.xml';

interface RelationshipEntry {
  id: string;
  type: string;
  target: string;
  targetMode: string | null;
}

/** A relationship id rewritten on the merge-source side to clear a collision. */
export interface RenumberedRelationshipId {
  previousId: string;
  nextId: string;
  type: string;
}

function relsPathFor(partPath: string): string {
  const directory = posix.dirname(partPath);
  return `${directory === '.' ? '' : `${directory}/`}_rels/${posix.basename(partPath)}.rels`;
}

/** Resolve an OPC relationship target against its owning part's directory. */
function resolveTarget(ownerPart: string, target: string): string {
  return normalizeOpcRelationshipTarget({ ownerPart, target }).target;
}

/** Read the file stored under `path`, matched ignoring ASCII case. */
async function getStoredFile(archive: DocxArchive, path: string): Promise<string | null> {
  const stored = storedEntry(archive, path);
  return stored === undefined ? null : archive.getFile(stored);
}

async function readRelationships(
  archive: DocxArchive,
  partPath: string,
): Promise<Map<string, RelationshipEntry>> {
  const xml = await getStoredFile(archive, relsPathFor(partPath));
  const entries = new Map<string, RelationshipEntry>();
  if (!xml) return entries;
  const document = parseXml(xml);
  for (const element of Array.from(
    document.getElementsByTagNameNS(PACKAGE_REL_NS, 'Relationship'),
  )) {
    const id = element.getAttribute('Id');
    const type = element.getAttribute('Type');
    if (!id || !type) continue;
    entries.set(id, {
      id,
      type,
      target: element.getAttribute('Target') ?? '',
      targetMode: element.hasAttribute('TargetMode') ? element.getAttribute('TargetMode') : null,
    });
  }
  return entries;
}

/** Two entries are interchangeable when type, target, and mode all agree. */
function sameRelationship(left: RelationshipEntry, right: RelationshipEntry): boolean {
  return (
    left.type === right.type &&
    left.target === right.target &&
    left.targetMode === right.targetMode
  );
}

/**
 * Does this attribute hold a relationship id? Every `r:*` attribute does, and
 * so does `o:relid`, which `v:imagedata` may name its image by
 * (vml-officeDrawing.xsd types it `r:ST_RelationshipId`). Missing `o:relid`
 * would leave such a picture bound to an id that was renumbered away.
 *
 * @conformance ECMA-376 edition 5, Part 4 § 19.1.2.11
 */
function isRelationshipReference(attribute: Attr): boolean {
  return attribute.namespaceURI === OFFICE_REL_NS
    || (attribute.namespaceURI === OFFICE_VML_NS && attribute.localName === 'relid');
}

/** Rewrite every relationship-reference attribute value through `mapping`. */
function remapRelationshipAttributes(root: Element, mapping: ReadonlyMap<string, string>): number {
  let rewrites = 0;
  const visit = (element: Element): void => {
    for (let i = 0; i < element.attributes.length; i++) {
      const attribute = element.attributes.item(i)!;
      if (!isRelationshipReference(attribute)) continue;
      const next = mapping.get(attribute.value);
      if (next === undefined) continue;
      attribute.value = next;
      rewrites++;
    }
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) visit(child as Element);
    }
  };
  visit(root);
  return rewrites;
}

/**
 * Give `rewriteArchive` a relationship id space disjoint from `againstArchive`'s.
 *
 * Only ids that mean *different things* on the two sides are rewritten; an id
 * resolving identically on both is left in place so unchanged references stay
 * byte-stable. Runs before any `document.xml` extraction so every downstream
 * step sees the rewritten archive.
 *
 * Which side to rewrite is not arbitrary: the output package is a clone of the
 * base side, so rewriting the base would renumber the very table the result
 * inherits, churning ids for no benefit. Always pass the side that will be the
 * *merge source* -- the original for in-place output, the revised for rebuild,
 * since each mode clones the opposite package.
 *
 * `payloadSwappedIds` names ids that resolve to the same type and target on
 * both sides but to different payloads (a picture whose image bytes were
 * replaced in place). They are renumbered too, so the picture's markup
 * differs between the sides, the comparison tracks the swap, and the import
 * copies the original payload aside under the new id (#1430).
 *
 * @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
 * @see https://github.com/UseJunior/safe-docx/issues/1430
 */
export async function renumberCollidingRelationshipIds(
  rewriteArchive: DocxArchive,
  againstArchive: DocxArchive,
  { payloadSwappedIds = new Set<string>() }: { payloadSwappedIds?: ReadonlySet<string> } = {},
): Promise<RenumberedRelationshipId[]> {
  const againstRels = await readRelationships(againstArchive, DOCUMENT_PART);
  const rewriteRels = await readRelationships(rewriteArchive, DOCUMENT_PART);
  if (againstRels.size === 0 || rewriteRels.size === 0) return [];

  const taken = new Set<string>([...againstRels.keys(), ...rewriteRels.keys()]);
  let nextOrdinal = 1;
  const allocateId = (): string => {
    let candidate = `rId${nextOrdinal++}`;
    while (taken.has(candidate)) candidate = `rId${nextOrdinal++}`;
    taken.add(candidate);
    return candidate;
  };

  const renumbered: RenumberedRelationshipId[] = [];
  const mapping = new Map<string, string>();
  for (const [id, entry] of rewriteRels) {
    const counterpart = againstRels.get(id);
    if (!counterpart) continue;
    if (sameRelationship(counterpart, entry) && !payloadSwappedIds.has(id)) continue;
    const nextId = allocateId();
    mapping.set(id, nextId);
    renumbered.push({ previousId: id, nextId, type: entry.type });
  }
  if (mapping.size === 0) return [];

  // Rewrite the relationship table on the side being renumbered.
  const requestedRels = relsPathFor(DOCUMENT_PART);
  const relsPath = storedEntry(rewriteArchive, requestedRels) ?? requestedRels;
  const relsXml = await rewriteArchive.getFile(relsPath);
  if (relsXml) {
    const relsDoc = parseXml(relsXml);
    for (const element of Array.from(
      relsDoc.getElementsByTagNameNS(PACKAGE_REL_NS, 'Relationship'),
    )) {
      const id = element.getAttribute('Id');
      const next = id ? mapping.get(id) : undefined;
      if (next) element.setAttribute('Id', next);
    }
    rewriteArchive.setFile(relsPath, serializer.serializeToString(relsDoc));
  }

  // Rewrite every reference in that side's main story.
  const documentXml = await rewriteArchive.getDocumentXml();
  const documentDoc = parseXml(documentXml);
  if (documentDoc.documentElement) {
    remapRelationshipAttributes(documentDoc.documentElement, mapping);
    rewriteArchive.setDocumentXml(serializer.serializeToString(documentDoc));
  }

  return renumbered;
}

/** Register a content type for a copied part, carrying the source override. */
async function ensureContentType(
  sourceArchive: DocxArchive,
  resultArchive: DocxArchive,
  partPath: string,
  registerAs: string = partPath,
): Promise<void> {
  const resultXml = await resultArchive.getFile(CONTENT_TYPES_PATH);
  if (!resultXml) return;
  const resultDoc = parseXml(resultXml);
  const partName = `/${registerAs}`;
  const overrides = Array.from(resultDoc.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Override'));
  const samePartName = (element: Element, name: string): boolean =>
    (element.getAttribute('PartName') ?? '').toLowerCase() === name.toLowerCase();
  if (overrides.some((element) => samePartName(element, partName))) return;

  const sourceXml = await sourceArchive.getFile(CONTENT_TYPES_PATH);
  if (!sourceXml) return;
  const sourceDoc = parseXml(sourceXml);
  const sourceOverride = Array.from(
    sourceDoc.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Override'),
  ).find((element) => samePartName(element, `/${partPath}`));

  if (sourceOverride) {
    const element = resultDoc.createElementNS(CONTENT_TYPES_NS, 'Override');
    element.setAttribute('PartName', partName);
    element.setAttribute('ContentType', sourceOverride.getAttribute('ContentType') ?? '');
    resultDoc.documentElement?.appendChild(element);
    resultArchive.setFile(CONTENT_TYPES_PATH, serializer.serializeToString(resultDoc));
    return;
  }

  // No override: the part is typed by extension, so carry the Default across.
  const extension = posix.extname(registerAs).replace(/^\./, '').toLowerCase();
  if (!extension) return;
  const defaults = Array.from(resultDoc.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Default'));
  if (defaults.some((element) => element.getAttribute('Extension')?.toLowerCase() === extension)) {
    return;
  }
  const sourceDefault = Array.from(
    sourceDoc.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Default'),
  ).find((element) => element.getAttribute('Extension')?.toLowerCase() === extension);
  if (!sourceDefault) return;
  const element = resultDoc.createElementNS(CONTENT_TYPES_NS, 'Default');
  element.setAttribute('Extension', extension);
  element.setAttribute('ContentType', sourceDefault.getAttribute('ContentType') ?? '');
  resultDoc.documentElement?.insertBefore(element, resultDoc.documentElement.firstChild);
  resultArchive.setFile(CONTENT_TYPES_PATH, serializer.serializeToString(resultDoc));
}

/**
 * Whether `resultArchive` holds an entry whose part name matches `partPath`
 * ignoring ASCII case, as part names compare: a case-variant entry occupies
 * the name too, and landing beside it would leave two equivalent parts (#1676).
 */
function occupiedIgnoringCase(resultArchive: DocxArchive, partPath: string): boolean {
  return storedEntry(resultArchive, partPath) !== undefined;
}

/** Whether a new part may land at `partPath`: neither it nor its relationships sidecar is held. */
function freeForNewPart(resultArchive: DocxArchive, partPath: string): boolean {
  return !occupiedIgnoringCase(resultArchive, partPath) &&
    !occupiedIgnoringCase(resultArchive, relsPathFor(partPath));
}

/** Pick a package part path that is free in `resultArchive`, ignoring ASCII case. */
function allocatePartPath(resultArchive: DocxArchive, partPath: string): string {
  const extension = posix.extname(partPath);
  const stem = partPath.slice(0, partPath.length - extension.length);
  for (let ordinal = 1; ; ordinal++) {
    const candidate = `${stem}_merged${ordinal}${extension}`;
    if (freeForNewPart(resultArchive, candidate)) return candidate;
  }
}

/**
 * Copy a part and, transitively, every part its own relationships reach.
 *
 * Returns the path the part actually landed on. The two packages number their
 * parts independently, so the source's `word/header7.xml` and the base's are
 * routinely unrelated documents under one name. Reusing an occupied path
 * because the name matches would bind the imported relationship to the base's
 * content -- the same silent mis-binding this module exists to prevent -- so a
 * conflicting name is copied aside and the caller retargets to the new path.
 */
async function copyPartClosure(
  sourceArchive: DocxArchive,
  resultArchive: DocxArchive,
  requestedPath: string,
  copiedAs: Map<string, string>,
  payloads: { source: PayloadFingerprints; result: PayloadFingerprints },
): Promise<string> {
  const partPath = storedEntry(sourceArchive, requestedPath) ?? requestedPath;
  const already = copiedAs.get(partPath);
  if (already !== undefined) return already;

  const bytes = await sourceArchive.getFileBuffer(partPath);
  if (!bytes) {
    copiedAs.set(partPath, partPath);
    return partPath;
  }

  let targetPath = partPath;
  const existing = resultArchive.hasFile(partPath)
    ? await resultArchive.getFileBuffer(partPath)
    : null;
  // Identical bytes are only the same part when what it reaches is the same
  // too: a chart whose embedded workbook was replaced keeps byte-identical
  // chart XML. Reusing the base's chart would bind the import to the base's
  // workbook (#1430). Deciding before any relationship below is written keeps
  // a cycle's back-edge pointing at the part's final landing place.
  const reused = existing !== null && existing.length === bytes.length &&
    existing.every((byte, index) => byte === bytes[index]) &&
    await payloads.source.closureOf(partPath) === await payloads.result.closureOf(partPath);
  if (existing === null && freeForNewPart(resultArchive, partPath)) {
    resultArchive.setFile(partPath, bytes);
    await ensureContentType(sourceArchive, resultArchive, partPath);
  } else if (!reused) {
    targetPath = allocatePartPath(resultArchive, partPath);
    resultArchive.setFile(targetPath, bytes);
    await ensureContentType(sourceArchive, resultArchive, partPath, targetPath);
  }
  // Identical payload: the base already carries this exact part, so reuse it.
  copiedAs.set(partPath, targetPath);

  const nested = await readRelationships(sourceArchive, partPath);
  if (nested.size === 0) return targetPath;

  // Recurse first: a nested target may itself be copied aside, and this part's
  // own rels must then point at wherever it actually landed.
  const nestedRewrites = new Map<string, string>();
  for (const entry of nested.values()) {
    if (!leadsToPackagePart(entry.target, entry.targetMode)) continue;
    const sourceTarget = resolveTarget(partPath, entry.target);
    const landedTarget = await copyPartClosure(
      sourceArchive,
      resultArchive,
      sourceTarget,
      copiedAs,
      payloads,
    );
    if (landedTarget !== sourceTarget) {
      nestedRewrites.set(entry.id, posix.relative(posix.dirname(targetPath), landedTarget));
    }
  }

  const nestedRelsPath = relsPathFor(targetPath);
  if (!occupiedIgnoringCase(resultArchive, nestedRelsPath)) {
    const nestedRelsXml = await getStoredFile(sourceArchive, relsPathFor(partPath));
    if (nestedRelsXml) {
      if (nestedRewrites.size === 0) {
        resultArchive.setFile(nestedRelsPath, nestedRelsXml);
      } else {
        const relsDoc = parseXml(nestedRelsXml);
        for (const element of Array.from(
          relsDoc.getElementsByTagNameNS(PACKAGE_REL_NS, 'Relationship'),
        )) {
          const rewritten = nestedRewrites.get(element.getAttribute('Id') ?? '');
          if (rewritten) element.setAttribute('Target', rewritten);
        }
        resultArchive.setFile(nestedRelsPath, serializer.serializeToString(relsDoc));
      }
    }
  }
  return targetPath;
}

export interface ImportedRelationship {
  id: string;
  type: string;
  target: string;
  /**
   * For an internal target: the package part the merge source's relationship
   * reaches, and the path that part landed on in the result. They differ when
   * a name collision copied the part aside (`word/footer2_merged1.xml`), so a
   * check that needs the part's source content must follow this mapping
   * rather than look the landed name up in the inputs (#1797).
   */
  sourcePartPath?: string;
  partPath?: string;
}

/**
 * Bring what one relationship of `sourceOwnerPart` reaches into
 * `resultArchive`, for a relationship that `resultOwnerPart` is about to
 * declare, and return the `Target` that relationship must carry there.
 *
 * An external target (a hyperlink's URL) needs no part, so it is returned
 * as it stands. An internal target is copied with its own transitive
 * relationships under the rules {@link importReferencedRelationships}
 * follows (an identical part with an identical closure is reused; a
 * conflicting name is copied aside), then expressed relative to
 * `resultOwnerPart`, whose directory may differ from the source owner's.
 *
 * @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
 * @see https://github.com/UseJunior/safe-docx/issues/1381
 */
export async function importRelationshipTarget(
  sourceArchive: DocxArchive,
  sourceOwnerPart: string,
  relationship: { target: string; targetMode: string | null },
  resultArchive: DocxArchive,
  resultOwnerPart: string,
): Promise<string> {
  if (!leadsToPackagePart(relationship.target, relationship.targetMode)) return relationship.target;
  const sourceTarget = resolveTarget(sourceOwnerPart, relationship.target);
  const landedTarget = await copyPartClosure(
    sourceArchive,
    resultArchive,
    sourceTarget,
    new Map(),
    {
      source: new PayloadFingerprints(sourceArchive),
      result: new PayloadFingerprints(resultArchive),
    },
  );
  return posix.relative(posix.dirname(resultOwnerPart), landedTarget);
}

/**
 * Pull every relationship the merged document references but the base package
 * lacks, copying target parts and registering their content types.
 *
 * The merged `document.xml` carries references from both sides, but the result
 * archive is a clone of one side only. Without this import, a reference that
 * originated on the other side dangles.
 */
export async function importReferencedRelationships(
  mergeSourceArchive: DocxArchive,
  resultArchive: DocxArchive,
  mergedDocumentXml: string,
): Promise<ImportedRelationship[]> {
  const document = parseXml(mergedDocumentXml);
  const root = document.documentElement;
  if (!root) return [];

  const referenced = new Set<string>();
  const collect = (element: Element): void => {
    for (let i = 0; i < element.attributes.length; i++) {
      const attribute = element.attributes.item(i)!;
      if (isRelationshipReference(attribute) && attribute.value) {
        referenced.add(attribute.value);
      }
    }
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) collect(child as Element);
    }
  };
  collect(root);
  if (referenced.size === 0) return [];

  const resultRels = await readRelationships(resultArchive, DOCUMENT_PART);
  const sourceRels = await readRelationships(mergeSourceArchive, DOCUMENT_PART);

  // An id already present in the result is only satisfied if it means the same
  // thing there. Renumbering plus reserving hyperlink ids against both tables
  // should make a genuine conflict unreachable; if one survives, importing
  // would be wrong and skipping would silently mis-bind, so say so rather than
  // pick one.
  for (const id of referenced) {
    const held = resultRels.get(id);
    const source = sourceRels.get(id);
    if (held && source && !sameRelationship(held, source)) {
      throw new Error(
        `Relationship id ${id} means different things in the base ` +
        `(${held.type} -> ${held.target}) and the merge source ` +
        `(${source.type} -> ${source.target}); id spaces failed to stay disjoint.`,
      );
    }
  }

  const missing = [...referenced].filter((id) => !resultRels.has(id));
  if (missing.length === 0) return [];

  const importable = missing
    .map((id) => sourceRels.get(id))
    .filter((entry): entry is RelationshipEntry => entry !== undefined);
  if (importable.length === 0) return [];

  const requestedRels = relsPathFor(DOCUMENT_PART);
  const relsPath = storedEntry(resultArchive, requestedRels) ?? requestedRels;
  const relsXml = await resultArchive.getFile(relsPath);
  const relsDoc = relsXml
    ? parseXml(relsXml)
    : parseXml(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="${PACKAGE_REL_NS}"></Relationships>`,
      );
  const relsRoot = relsDoc.documentElement;
  if (!relsRoot) return [];

  const copiedAs = new Map<string, string>();
  // Copies land on free paths, so they never change what a base part reaches.
  const payloads = {
    source: new PayloadFingerprints(mergeSourceArchive),
    result: new PayloadFingerprints(resultArchive),
  };
  const imported: ImportedRelationship[] = [];
  for (const entry of importable) {
    let target = entry.target;
    let parts: Pick<ImportedRelationship, 'sourcePartPath' | 'partPath'> = {};
    if (leadsToPackagePart(entry.target, entry.targetMode)) {
      const sourceTarget = resolveTarget(DOCUMENT_PART, entry.target);
      const landedTarget = await copyPartClosure(
        mergeSourceArchive,
        resultArchive,
        sourceTarget,
        copiedAs,
        payloads,
      );
      // The part may have been copied aside to dodge a name collision; point
      // the relationship at where it actually landed, not where it came from.
      if (landedTarget !== sourceTarget) {
        target = posix.relative(posix.dirname(DOCUMENT_PART), landedTarget);
      }
      parts = { sourcePartPath: storedEntry(mergeSourceArchive, sourceTarget) ?? sourceTarget, partPath: landedTarget };
    }
    const element = relsDoc.createElementNS(PACKAGE_REL_NS, 'Relationship');
    element.setAttribute('Id', entry.id);
    element.setAttribute('Type', entry.type);
    element.setAttribute('Target', target);
    if (entry.targetMode) element.setAttribute('TargetMode', entry.targetMode);
    relsRoot.appendChild(element);
    imported.push({ id: entry.id, type: entry.type, target, ...parts });
  }
  resultArchive.setFile(relsPath, serializer.serializeToString(relsDoc));
  return imported;
}

/** A relationship a story entry needs in the result owner part's table. */
interface PlannedStoryRelationship {
  id: string;
  type: string;
  target: string;
  targetMode: string | null;
  /** Owner part whose relationship table defines `target` before the import. */
  sourceOwnerPart: string;
}

/** Relationship identifiers a story entry was rewritten to, and how to land them. */
export interface StoryRelationshipImportPlan {
  /** Source relationship id to the id it carries in the result owner part. */
  mapping: ReadonlyMap<string, string>;
  /** Write the relationships the rewritten entry needs into the result package. */
  commit(): Promise<void>;
}

/**
 * Rewrite the relationship references inside `roots`, story entries copied from
 * `sourceOwnerPart` of `sourceArchive`, so they resolve against
 * `resultOwnerPart` of `resultArchive`.
 *
 * Relationship ids are local to their owning part, so an entry moved between
 * packages must be re-expressed against the destination part's table: an id
 * whose relationship the destination already declares with the same type,
 * target and mode is reused, so unchanged hyperlinks compare equal; any other
 * id gets a fresh id unused by both tables. With `comparePayloads`, a
 * relationship to a part is only reused if that part and all it reaches hold
 * the same bytes: both packages can have a different `media/image1.png`. The
 * comparison of two notes in place goes without it: it takes no notes that
 * hold more than links. `roots` are rewritten immediately;
 * the destination table is only written by `commit`, so a caller that abandons
 * the rewritten entry leaves the result package untouched. Internal targets
 * are copied with their closure by {@link importRelationshipTarget} on commit.
 *
 * @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
 * @see https://github.com/UseJunior/safe-docx/issues/1389
 */
export async function planStoryRelationshipImport(
  roots: readonly Element[],
  sourceArchive: DocxArchive,
  sourceOwnerPart: string,
  resultArchive: DocxArchive,
  resultOwnerPart: string,
  { comparePayloads = false }: { readonly comparePayloads?: boolean } = {},
): Promise<StoryRelationshipImportPlan> {
  const referenced = new Set<string>();
  const collect = (element: Element): void => {
    for (let i = 0; i < element.attributes.length; i++) {
      const attribute = element.attributes.item(i)!;
      if (isRelationshipReference(attribute) && attribute.value) referenced.add(attribute.value);
    }
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) collect(child as Element);
    }
  };
  roots.forEach(collect);
  const [sourceRels, resultRels] = await Promise.all([
    readRelationships(sourceArchive, sourceOwnerPart),
    readRelationships(resultArchive, resultOwnerPart),
  ]);
  const taken = new Set<string>([...sourceRels.keys(), ...resultRels.keys()]);
  let nextOrdinal = 1;
  const allocateId = (): string => {
    let candidate = `rId${nextOrdinal++}`;
    while (taken.has(candidate)) candidate = `rId${nextOrdinal++}`;
    taken.add(candidate);
    return candidate;
  };
  const sameOwnerDirectory = posix.dirname(sourceOwnerPart) === posix.dirname(resultOwnerPart);
  const payloads = {
    source: new PayloadFingerprints(sourceArchive),
    result: new PayloadFingerprints(resultArchive),
  };
  const reaches = async (held: RelationshipEntry, source: RelationshipEntry): Promise<boolean> => {
    if (!sameRelationship(held, source)) return false;
    if (source.targetMode === 'External') return true;
    if (!sameOwnerDirectory) return false;
    if (!comparePayloads || !leadsToPackagePart(source.target, source.targetMode)) return true;
    return await payloads.source.closureOf(resolveTarget(sourceOwnerPart, source.target)) ===
      await payloads.result.closureOf(resolveTarget(resultOwnerPart, held.target));
  };
  const mapping = new Map<string, string>();
  const planned: PlannedStoryRelationship[] = [];
  for (const id of referenced) {
    const source = sourceRels.get(id);
    // A dangling source reference stays as authored; publication gates judge it.
    if (!source) continue;
    let reusable: RelationshipEntry | undefined;
    for (const held of resultRels.values()) {
      if (!await reaches(held, source)) continue;
      reusable = held;
      break;
    }
    if (reusable) {
      mapping.set(id, reusable.id);
      continue;
    }
    const nextId = allocateId();
    mapping.set(id, nextId);
    planned.push({ ...source, id: nextId, sourceOwnerPart });
  }
  for (const root of roots) remapRelationshipAttributes(root, mapping);
  return {
    mapping,
    async commit(): Promise<void> {
      if (planned.length === 0) return;
      const requestedRels = relsPathFor(resultOwnerPart);
      const relsPath = storedEntry(resultArchive, requestedRels) ?? requestedRels;
      const relsXml = await resultArchive.getFile(relsPath);
      const relsDoc = parseXml(
        // An empty part, which some writers leave behind, counts as a missing one.
        relsXml ||
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="${PACKAGE_REL_NS}"></Relationships>`,
      );
      const relsRoot = relsDoc.documentElement;
      if (!relsRoot) throw new Error(`Relationship table '${relsPath}' has no root element`);
      for (const entry of planned) {
        const target = await importRelationshipTarget(
          sourceArchive,
          entry.sourceOwnerPart,
          entry,
          resultArchive,
          resultOwnerPart,
        );
        const element = relsDoc.createElementNS(PACKAGE_REL_NS, 'Relationship');
        element.setAttribute('Id', entry.id);
        element.setAttribute('Type', entry.type);
        element.setAttribute('Target', target);
        if (entry.targetMode) element.setAttribute('TargetMode', entry.targetMode);
        relsRoot.appendChild(element);
      }
      resultArchive.setFile(relsPath, serializer.serializeToString(relsDoc));
    },
  };
}

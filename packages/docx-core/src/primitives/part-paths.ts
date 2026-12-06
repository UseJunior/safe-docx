/**
 * part-paths — locate a WordprocessingML package's parts through its
 * relationships instead of fixed ZIP paths.
 *
 * OPC names a part by its relationship from a source, not by its location:
 * the main document is whatever part the package's officeDocument
 * relationship targets, and the styles, numbering, settings, notes, comments
 * and theme parts are whatever the main document's relationships of those
 * types target. Word writes `word/document.xml`, `word/styles.xml` and so on,
 * and most tools copy that layout, but a package may use any part names.
 * Reading and writing at the conventional paths in such a package skips the
 * real parts (and, for comparison output, leaves revision records that
 * accept/reject never visit), so every docx-core read or write of these
 * parts resolves its path here.
 *
 * A part with no usable relationship falls back to its conventional name in
 * the main document's directory, which for the usual `word/document.xml` is
 * the conventional path itself. That keeps relationship-less test fixtures
 * and minimal packages working exactly as before, and gives a part created
 * later (comments, footnotes) the name its new relationship will target.
 */

import { normalizeOpcRelationshipTarget } from './opc-target.js';
import { relationshipPartPath } from './relationships.js';
import { parseXml } from './xml.js';
import { posix } from '../runtime/posix.js';

const OPC_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TRANSITIONAL_RELATIONSHIP_PREFIX = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const STRICT_RELATIONSHIP_PREFIX = 'http://purl.oclc.org/ooxml/officeDocument/relationships/';

/** The package Relationships part, owned by the package root. */
export const PACKAGE_RELATIONSHIPS_PART_PATH = '_rels/.rels';

/** The conventional main document part, used when `_rels/.rels` names none. */
export const CONVENTIONAL_MAIN_DOCUMENT_PART_PATH = 'word/document.xml';

const CONTENT_TYPES_PART_PATH = '[Content_Types].xml';
const CONTENT_TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const WML_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const RELATIONSHIPS_CONTENT_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';
const MAIN_DOCUMENT_CONTENT_TYPES: readonly string[] = [
  `${WML_CONTENT_TYPE}document.main+xml`,
  `${WML_CONTENT_TYPE}template.main+xml`,
  'application/vnd.ms-word.document.macroEnabled.main+xml',
  'application/vnd.ms-word.template.macroEnabledTemplate.main+xml',
];

const both = (name: string): readonly string[] => [
  `${TRANSITIONAL_RELATIONSHIP_PREFIX}${name}`,
  `${STRICT_RELATIONSHIP_PREFIX}${name}`,
];

/**
 * Relationship types that select the main document part from the package,
 * in the Transitional and Strict vocabularies.
 */
export const OFFICE_DOCUMENT_RELATIONSHIP_TYPES: readonly string[] = both('officeDocument');

/** The parts docx-core reads or writes beside the main document. */
export type MainDocumentRelatedPart =
  | 'styles'
  | 'numbering'
  | 'theme'
  | 'settings'
  | 'footnotes'
  | 'endnotes'
  | 'comments'
  | 'commentsExtended'
  | 'people'
  | 'glossary';

interface RelatedPartSpec {
  /** Relationship types from the main document part that select the part. */
  types: readonly string[];
  /** Name relative to the main document part's directory when unrelated. */
  conventionalName: string;
  /** Content type the part is declared with in `[Content_Types].xml`. */
  contentType: string;
}

const RELATED_PARTS: Readonly<Record<MainDocumentRelatedPart, RelatedPartSpec>> = {
  styles: { types: both('styles'), conventionalName: 'styles.xml', contentType: `${WML_CONTENT_TYPE}styles+xml` },
  numbering: { types: both('numbering'), conventionalName: 'numbering.xml', contentType: `${WML_CONTENT_TYPE}numbering+xml` },
  theme: { types: both('theme'), conventionalName: 'theme/theme1.xml', contentType: 'application/vnd.openxmlformats-officedocument.theme+xml' },
  settings: { types: both('settings'), conventionalName: 'settings.xml', contentType: `${WML_CONTENT_TYPE}settings+xml` },
  footnotes: { types: both('footnotes'), conventionalName: 'footnotes.xml', contentType: `${WML_CONTENT_TYPE}footnotes+xml` },
  endnotes: { types: both('endnotes'), conventionalName: 'endnotes.xml', contentType: `${WML_CONTENT_TYPE}endnotes+xml` },
  comments: { types: both('comments'), conventionalName: 'comments.xml', contentType: `${WML_CONTENT_TYPE}comments+xml` },
  commentsExtended: {
    types: ['http://schemas.microsoft.com/office/2011/relationships/commentsExtended'],
    conventionalName: 'commentsExtended.xml',
    contentType: `${WML_CONTENT_TYPE}commentsExtended+xml`,
  },
  people: {
    types: ['http://schemas.microsoft.com/office/2011/relationships/people'],
    conventionalName: 'people.xml',
    contentType: `${WML_CONTENT_TYPE}people+xml`,
  },
  glossary: {
    types: both('glossaryDocument'),
    conventionalName: 'glossary/document.xml',
    contentType: `${WML_CONTENT_TYPE}document.glossary+xml`,
  },
};

type PartKind = 'document' | MainDocumentRelatedPart;

/** Lower-cased content type → the kind of part it declares. */
const KIND_BY_CONTENT_TYPE: ReadonlyMap<string, PartKind | 'relationships'> = new Map<string, PartKind | 'relationships'>([
  [RELATIONSHIPS_CONTENT_TYPE, 'relationships'],
  ...MAIN_DOCUMENT_CONTENT_TYPES.map((type) => [type.toLowerCase(), 'document'] as [string, PartKind]),
  ...(Object.entries(RELATED_PARTS) as Array<[MainDocumentRelatedPart, RelatedPartSpec]>)
    .map(([kind, spec]) => [spec.contentType.toLowerCase(), kind] as [string, PartKind]),
]);

type DeclaredKind = (path: string) => PartKind | 'relationships' | undefined;

/**
 * The kind of part `[Content_Types].xml` declares each part to be, from its
 * Override, or from the `rels` extension Default for a Relationships part.
 * Other Defaults (such as `xml` → `application/xml`) and unknown content
 * types declare nothing, and so does a missing or malformed part.
 */
function declaredKindLookup(contentTypesXml: string | null | undefined): DeclaredKind {
  if (!contentTypesXml) return () => undefined;
  let types: Document;
  try {
    types = parseXml(contentTypesXml);
  } catch {
    return () => undefined;
  }
  const overrides = new Map<string, string>();
  for (const override of Array.from(types.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Override'))) {
    const partName = override.getAttribute('PartName');
    const contentType = override.getAttribute('ContentType');
    if (partName && contentType) overrides.set(partName.replace(/^\//, '').toLowerCase(), contentType.toLowerCase());
  }
  const relationshipExtensions = new Set<string>();
  for (const entry of Array.from(types.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Default'))) {
    if (entry.getAttribute('ContentType')?.toLowerCase() === RELATIONSHIPS_CONTENT_TYPE) {
      relationshipExtensions.add((entry.getAttribute('Extension') ?? '').toLowerCase());
    }
  }
  return (path) => {
    const override = overrides.get(path.toLowerCase());
    if (override !== undefined) return KIND_BY_CONTENT_TYPE.get(override);
    return relationshipExtensions.has(posix.extname(path).slice(1).toLowerCase()) ? 'relationships' : undefined;
  };
}

/**
 * A relationship selects a part of `kind` only if the part exists and is
 * not declared to be another kind of part: each WordprocessingML part type
 * has its own content type (the main document part's is document.main+xml
 * or template.main+xml). Without this, a dangling relationship would pick
 * up whatever part later appears at its target, such as a comments part or
 * a Relationships part.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.10
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.11
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.12
 */
function selectableAs(kind: PartKind, hasPart: HasPart, declaredKind: DeclaredKind): HasPart {
  return (path) => {
    if (!hasPart(path)) return false;
    const declared = declaredKind(path);
    return declared === undefined || declared === kind;
  };
}

/** Resolved part names of one WordprocessingML package. */
export interface DocxPartPaths {
  /** Main document part. */
  readonly document: string;
  /** Relationships part owned by the main document part. */
  readonly documentRels: string;
  readonly styles: string;
  readonly numbering: string;
  readonly theme: string;
  readonly settings: string;
  readonly footnotes: string;
  readonly endnotes: string;
  readonly comments: string;
  readonly commentsExtended: string;
  readonly people: string;
  readonly glossary: string;
}

/** What the resolver needs from a package: text of a part, and whether a part exists. */
export interface PackagePartSource {
  readTextOrNull(path: string): Promise<string | null>;
  hasFile(path: string): boolean;
}

type SyncRead = (path: string) => string | null | undefined;
type HasPart = (path: string) => boolean;

/**
 * The first internal relationship in `relationshipsXml` whose type is one of
 * `types` and whose target, resolved against `ownerPart`, is a part that
 * exists. A malformed Relationships part, an unsafe target or a target that
 * names no part selects nothing, so callers fall back rather than fail.
 */
export function findRelatedPartPathInRelationships(
  relationshipsXml: string | null | undefined,
  ownerPart: string,
  types: readonly string[],
  hasPart: HasPart,
): string | undefined {
  if (!relationshipsXml) return undefined;
  let relationships: Element[];
  try {
    relationships = Array.from(
      parseXml(relationshipsXml).getElementsByTagNameNS(OPC_RELATIONSHIPS_NS, 'Relationship'),
    );
  } catch {
    return undefined;
  }
  for (const relationship of relationships) {
    if (relationship.getAttribute('TargetMode') === 'External') continue;
    if (!types.includes(relationship.getAttribute('Type') ?? '')) continue;
    const target = relationship.getAttribute('Target');
    if (!target) continue;
    let path: string;
    try {
      path = normalizeOpcRelationshipTarget({ ownerPart, target }).target;
    } catch {
      continue;
    }
    if (hasPart(path)) return path;
  }
  return undefined;
}

function internalRelationshipTargets(
  relationshipsXml: string | null | undefined,
  ownerPart: string,
  includeType: (type: string) => boolean,
): string[] {
  if (!relationshipsXml) return [];
  let relationships: Element[];
  try {
    relationships = Array.from(
      parseXml(relationshipsXml).getElementsByTagNameNS(OPC_RELATIONSHIPS_NS, 'Relationship'),
    );
  } catch {
    return [];
  }
  const targets: string[] = [];
  for (const relationship of relationships) {
    if (relationship.getAttribute('TargetMode') === 'External') continue;
    if (!includeType(relationship.getAttribute('Type') ?? '')) continue;
    const target = relationship.getAttribute('Target');
    if (!target) continue;
    try {
      targets.push(normalizeOpcRelationshipTarget({ ownerPart, target }).target);
    } catch {
      // An unsafe target names no part, so it claims none.
    }
  }
  return targets;
}

/**
 * Part names, lower-cased, that are already spoken for: every package
 * relationship's target and the targets of `ownerPart`'s relationships
 * except those of `exceptTypes` (whether or not the part exists), plus the
 * resolved names of the main document and of every related part whose
 * types are not in `exceptTypes`. A part
 * created at one of these names would connect a dangling relationship of
 * another type, so creating it could change which part resolution selects;
 * a dangling `officeDocument` relationship would even move the main
 * document. New parts avoid them.
 */
export async function claimedRelationshipTargets(
  source: PackagePartSource,
  ownerPart: string,
  exceptTypes: readonly string[] = [],
): Promise<Set<string>> {
  const packageTargets = internalRelationshipTargets(
    await source.readTextOrNull(PACKAGE_RELATIONSHIPS_PART_PATH), '/', () => true,
  );
  const ownerTargets = internalRelationshipTargets(
    await source.readTextOrNull(relationshipPartPath(ownerPart)), ownerPart, (type) => !exceptTypes.includes(type),
  );
  // Every other kind's resolved name too: a part with no relationship
  // resolves to its conventional name, so creating another kind of part
  // there would be read as that kind.
  const resolved = await resolveDocxPartPaths(source);
  const resolvedNames = [
    resolved.document,
    resolved.documentRels,
    ...(Object.entries(RELATED_PARTS) as Array<[MainDocumentRelatedPart, RelatedPartSpec]>)
      .filter(([, spec]) => !spec.types.some((type) => exceptTypes.includes(type)))
      .map(([kind]) => resolved[kind]),
  ];
  return new Set([...packageTargets, ...ownerTargets, ...resolvedNames].map((path) => path.toLowerCase()));
}

/** `path`, or the first `name-N.ext` beside it, that `isFree` accepts. */
function firstFreePartName(path: string, isFree: (candidate: string) => boolean): string {
  if (isFree(path)) return path;
  const extension = posix.extname(path);
  const stem = extension ? path.slice(0, -extension.length) : path;
  for (let n = 1; ; n++) {
    const candidate = `${stem}-${n}${extension}`;
    if (isFree(candidate)) return candidate;
  }
}

/**
 * Where a part of `types` that the package lacks should be created: the
 * target of an existing relationship of that type whose part is missing (so
 * the new part is connected to it), else `fallback`. A name that exists or
 * that a relationship of another type (or any package relationship)
 * targets is skipped, and the fallback then takes the first free
 * `name-N` variant, so creating the part never changes how the package's
 * other parts resolve.
 */
export async function partCreationPath(
  source: PackagePartSource,
  ownerPart: string,
  types: readonly string[],
  fallback: string,
): Promise<string> {
  const claimed = await claimedRelationshipTargets(source, ownerPart, types);
  const isFree = (path: string) => !source.hasFile(path) && !claimed.has(path.toLowerCase());
  const relationshipsXml = await source.readTextOrNull(relationshipPartPath(ownerPart));
  return findRelatedPartPathInRelationships(relationshipsXml, ownerPart, types, isFree)
    ?? firstFreePartName(fallback, isFree);
}

/**
 * The existing part that one of `ownerPart`'s relationships of `types`
 * targets, or undefined. No fallback: callers that need one use
 * {@link resolveDocxPartPaths}.
 */
export async function findRelatedPartPath(
  source: PackagePartSource,
  ownerPart: string,
  types: readonly string[],
): Promise<string | undefined> {
  const relationshipsXml = await source.readTextOrNull(relationshipPartPath(ownerPart));
  return findRelatedPartPathInRelationships(relationshipsXml, ownerPart, types, (path) => source.hasFile(path));
}

/** The relationship types that select one main-document-related part. */
export function relatedPartRelationshipTypes(part: MainDocumentRelatedPart): readonly string[] {
  return RELATED_PARTS[part].types;
}

/** `name` placed in the directory of `ownerPart` (the package root for a root-level part). */
export function siblingPartPath(ownerPart: string, name: string): string {
  const directory = posix.dirname(ownerPart);
  return directory === '.' || directory === '/' ? name : `${directory}/${name}`;
}

/**
 * The relationship `Target` that addresses `partPath` from `ownerPart`: the
 * path relative to the owner's directory.
 */
export function relationshipTargetFrom(ownerPart: string, partPath: string): string {
  const directory = posix.dirname(ownerPart);
  return directory === '.' || directory === '/' ? partPath : posix.relative(directory, partPath);
}

function mainDocumentPartPath(
  packageRelationshipsXml: string | null | undefined,
  hasPart: HasPart,
  declaredKind: DeclaredKind,
): string {
  return findRelatedPartPathInRelationships(
    packageRelationshipsXml, '/', OFFICE_DOCUMENT_RELATIONSHIP_TYPES, selectableAs('document', hasPart, declaredKind),
  ) ?? CONVENTIONAL_MAIN_DOCUMENT_PART_PATH;
}

function partPathsFor(
  document: string,
  mainRelationshipsXml: string | null | undefined,
  hasPart: HasPart,
  declaredKind: DeclaredKind,
): DocxPartPaths {
  const related = {} as Record<MainDocumentRelatedPart, string>;
  for (const [part, spec] of Object.entries(RELATED_PARTS) as Array<[MainDocumentRelatedPart, RelatedPartSpec]>) {
    related[part] = findRelatedPartPathInRelationships(
      mainRelationshipsXml, document, spec.types, selectableAs(part, hasPart, declaredKind),
    )
      ?? siblingPartPath(document, spec.conventionalName);
  }
  return { document, documentRels: relationshipPartPath(document), ...related };
}

/** The conventional part names Word writes, for a package with no relationships. */
export const CONVENTIONAL_DOCX_PART_PATHS: DocxPartPaths = Object.freeze(
  partPathsFor(CONVENTIONAL_MAIN_DOCUMENT_PART_PATH, null, () => false, () => undefined),
);

/**
 * Resolve the main document part through `_rels/.rels` and its related parts
 * through the main document's relationships, each falling back to its
 * conventional name when no relationship selects an existing part.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.10
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.11
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.12
 * @see https://github.com/UseJunior/safe-docx/issues/1645
 */
export async function resolveDocxPartPaths(source: PackagePartSource): Promise<DocxPartPaths> {
  const hasPart = (path: string) => source.hasFile(path);
  const declaredKind = declaredKindLookup(await source.readTextOrNull(CONTENT_TYPES_PART_PATH));
  const document = mainDocumentPartPath(
    await source.readTextOrNull(PACKAGE_RELATIONSHIPS_PART_PATH), hasPart, declaredKind,
  );
  return partPathsFor(document, await source.readTextOrNull(relationshipPartPath(document)), hasPart, declaredKind);
}

/**
 * Synchronous {@link resolveDocxPartPaths} over parts already held as text,
 * such as a revision-fidelity parts map.
 */
export function resolveDocxPartPathsSync(read: SyncRead, hasPart: HasPart = (path) => read(path) != null): DocxPartPaths {
  const declaredKind = declaredKindLookup(read(CONTENT_TYPES_PART_PATH));
  const document = mainDocumentPartPath(read(PACKAGE_RELATIONSHIPS_PART_PATH), hasPart, declaredKind);
  return partPathsFor(document, read(relationshipPartPath(document)), hasPart, declaredKind);
}

/**
 * Notes and comments parts at the paths Word writes them to.
 *
 * A package names these parts through the main document's relationships, and
 * each can have any path. The comparison reads and writes them by the usual
 * name, `word/footnotes.xml` and so on. A part somewhere else was not
 * compared at all: the redline carried only the revised text of an edited
 * footnote, with nothing to show the edit.
 *
 * So both inputs are brought to the usual names first. Only names change: the
 * part, its relationships part, its content type and every relationship that
 * names it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.7
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.4
 * @conformance ECMA-376 edition 5, Part 1 § 11.3.2
 * @see https://github.com/UseJunior/safe-docx/issues/2013
 */

import { XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { isUnattributedXmlParseError, parseXml, posix, XmlPartParseError } from '@usejunior/docx-core';
import { relationshipsPartPath, resolvePartPath } from './picturePayload.js';
import { leadsToPackagePart } from './relationshipTarget.js';

const PACKAGE_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT_TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const CONTENT_TYPES_PATH = '[Content_Types].xml';
const MAIN_DOCUMENT = 'word/document.xml';

/** Usual path, the end of the relationship type that names the part, and its root element. */
const PARTS = [
  ['word/footnotes.xml', '/relationships/footnotes', 'footnotes'],
  ['word/endnotes.xml', '/relationships/endnotes', 'endnotes'],
  ['word/comments.xml', '/relationships/comments', 'comments'],
  ['word/commentsExtended.xml', '/relationships/commentsExtended', 'commentsEx'],
  ['word/commentsIds.xml', '/relationships/commentsIds', 'commentsIds'],
  ['word/people.xml', '/relationships/people', 'people'],
] as const;

const serializer = new XMLSerializer();
const sameName = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

function isXmlParseError(error: unknown): boolean {
  return error instanceof XmlPartParseError || isUnattributedXmlParseError(error);
}

/** The stored name of `path`. Part names are equal ignoring ASCII case; an exact match comes first. */
function storedName(zip: JSZip, path: string): string | undefined {
  if (zip.file(path)) return path;
  return Object.keys(zip.files).find((name) => !zip.files[name]!.dir && sameName(name, path));
}

function decoded(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** The stored name of the part that `relationship`, which belongs to `owner`, names. */
function namedPart(zip: JSZip, owner: string, relationship: Element): string | undefined {
  const target = relationship.getAttribute('Target');
  if (!target || !leadsToPackagePart(target, relationship.getAttribute('TargetMode'))) return undefined;
  // Some packages also store the name in its percent-encoded form.
  return storedName(zip, resolvePartPath(owner, target)) ??
    storedName(zip, target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(owner), target));
}

/** The part that a relationships part belongs to. */
function ownerOf(relationshipsPath: string): string {
  const name = posix.basename(relationshipsPath).slice(0, -'.rels'.length);
  return posix.join(posix.dirname(posix.dirname(relationshipsPath)), name);
}

async function relationshipsIn(zip: JSZip, path: string): Promise<{ document: Document; relationships: Element[] }> {
  const document = parseXml(await zip.file(path)!.async('string'));
  return { document, relationships: Array.from(document.getElementsByTagNameNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship')) };
}

function rewrite(zip: JSZip, path: string, document: Document): void {
  zip.file(path, serializer.serializeToString(document), { createFolders: false, date: zip.file(path)!.date });
}

async function moveFile(zip: JSZip, from: string, to: string): Promise<void> {
  const file = zip.file(from)!;
  const content = await file.async('uint8array');
  delete zip.files[from];
  zip.file(to, content, { createFolders: false, date: file.date });
}

/** Give the part stored as `from` the name `to`, which no part has. */
async function movePart(zip: JSZip, from: string, to: string): Promise<void> {
  const own = storedName(zip, relationshipsPartPath(from));
  // Relationships left over from a part that is gone would now belong to this one.
  for (const name of Object.keys(zip.files)) {
    if (name !== own && sameName(name, relationshipsPartPath(to))) delete zip.files[name];
  }

  for (const path of Object.keys(zip.files).filter((name) => /(?:^|\/)_rels\/[^/]*\.rels$/iu.test(name))) {
    const owner = ownerOf(path);
    const ownsPart = path === own;
    let read: Awaited<ReturnType<typeof relationshipsIn>>;
    try {
      read = await relationshipsIn(zip, path);
    } catch (error) {
      // Nothing can follow relationships that are not XML, so there is nothing to update.
      if (!isXmlParseError(error)) throw error;
      continue;
    }
    let changed = false;
    for (const relationship of read.relationships) {
      const target = relationship.getAttribute('Target');
      if (!target || !leadsToPackagePart(target, relationship.getAttribute('TargetMode'))) continue;
      if (namedPart(zip, owner, relationship) === from) {
        relationship.setAttribute('Target', posix.relative(posix.dirname(ownsPart ? to : owner), to));
        changed = true;
      } else if (ownsPart && !target.startsWith('/')) {
        // The part's own relative targets start from its folder.
        relationship.setAttribute('Target', posix.relative(posix.dirname(to), posix.join(posix.dirname(from), target)));
        changed = true;
      }
    }
    if (changed) rewrite(zip, path, read.document);
  }

  const types = parseXml(await zip.file(CONTENT_TYPES_PATH)!.async('string'), { partName: CONTENT_TYPES_PATH });
  const overrides = Array.from(types.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Override'));
  const describes = (entry: Element, path: string, equal: (left: string, right: string) => boolean) => {
    const name = entry.getAttribute('PartName') ?? '';
    return equal(name, `/${path}`) || equal(decoded(name), `/${path}`);
  };
  const exact = (left: string, right: string) => left === right;
  const override = overrides.find((entry) => describes(entry, from, exact))
    ?? overrides.find((entry) => describes(entry, from, sameName) && !zip.file(decoded(entry.getAttribute('PartName')!).slice(1)));
  // An entry for a part that does not exist would now describe this one.
  for (const entry of overrides) if (entry !== override && describes(entry, to, sameName)) entry.parentNode!.removeChild(entry);
  if (override) {
    override.setAttribute('PartName', `/${to}`);
  } else {
    // Declared by its extension, which the new name can change.
    const extension = posix.extname(from).slice(1);
    const byExtension = Array.from(types.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Default'))
      .find((entry) => sameName(entry.getAttribute('Extension') ?? '', extension));
    const root = types.documentElement!;
    const added = types.createElementNS(CONTENT_TYPES_NS, root.prefix ? `${root.prefix}:Override` : 'Override');
    added.setAttribute('PartName', `/${to}`);
    added.setAttribute('ContentType', byExtension?.getAttribute('ContentType') ?? 'application/xml');
    root.appendChild(added);
  }
  rewrite(zip, CONTENT_TYPES_PATH, types);

  if (own) await moveFile(zip, own, relationshipsPartPath(to));
  await moveFile(zip, from, to);
}

function freeName(zip: JSZip, path: string): string {
  const stem = path.slice(0, -posix.extname(path).length);
  for (let n = 1; ; n++) {
    const candidate = `${stem}-${n}${posix.extname(path)}`;
    if (!storedName(zip, candidate) && !storedName(zip, relationshipsPartPath(candidate))) return candidate;
  }
}

async function mainRelationships(zip: JSZip): Promise<Element[]> {
  const path = storedName(zip, relationshipsPartPath(MAIN_DOCUMENT));
  if (!path) return [];
  try {
    return (await relationshipsIn(zip, path)).relationships;
  } catch (error) {
    // The comparison reports main relationships that are not XML itself.
    if (!isXmlParseError(error)) throw error;
    return [];
  }
}

/**
 * The stored name of the part of this kind that the main document names. The
 * usual path wins when several relationships of the kind exist, so that a
 * document that has the part there is left as it is.
 */
async function relatedPart(
  zip: JSZip, relationships: readonly Element[], [usual, type, rootName]: typeof PARTS[number],
): Promise<string | undefined> {
  const named = relationships
    .filter((relationship) => relationship.getAttribute('Type')?.endsWith(type))
    .flatMap((relationship) => namedPart(zip, MAIN_DOCUMENT, relationship) ?? []);
  if (named.includes(usual)) return usual;
  for (const path of named) {
    try {
      // A relationship can name some other kind of part by mistake.
      if (parseXml(await zip.file(path)!.async('string')).documentElement?.localName === rootName) return path;
    } catch (error) {
      if (!isXmlParseError(error)) throw error;
    }
  }
  return undefined;
}

/** `input` with its notes and comments parts at the usual paths; the same buffer if they are. */
export async function withConventionalPartPaths(input: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(input);
  let relationships = await mainRelationships(zip);
  let moved = false;
  for (const part of PARTS) {
    const [usual] = part;
    const current = await relatedPart(zip, relationships, part);
    if (!current || current === usual) continue;
    const occupant = storedName(zip, usual);
    if (occupant && occupant !== current) await movePart(zip, occupant, freeName(zip, usual));
    await movePart(zip, current, usual);
    relationships = await mainRelationships(zip);
    moved = true;
  }
  if (!moved) return input;
  for (const entry of Object.values(zip.files)) if (entry.dir) delete zip.files[entry.name];
  return await zip.generateAsync({
    type: typeof Buffer === 'undefined' ? 'uint8array' : 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  }) as Buffer;
}

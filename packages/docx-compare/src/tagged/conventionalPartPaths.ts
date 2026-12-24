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

import { posix } from 'node:path';
import { XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { isUnattributedXmlParseError, parseXml, XmlPartParseError } from '@usejunior/docx-core';
import { relationshipsPartPath, resolvePartPath } from './picturePayload.js';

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

function relationshipsIn(document: Document): Element[] {
  return Array.from(document.getElementsByTagNameNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship'));
}

/** The target of an internal relationship, or undefined for one outside the package. */
function internalTarget(relationship: Element): string | undefined {
  if (relationship.getAttribute('TargetMode') === 'External') return undefined;
  return relationship.getAttribute('Target') || undefined;
}

/** The stored name of `path`; part names are equal ignoring ASCII case. */
function storedName(zip: JSZip, path: string): string | undefined {
  if (zip.file(path)) return path;
  return Object.keys(zip.files).find((name) => !zip.files[name]!.dir && sameName(name, path));
}

function ownerOf(relationshipsPath: string): string {
  return posix.join(posix.dirname(posix.dirname(relationshipsPath)), posix.basename(relationshipsPath, '.rels'));
}

async function readXml(zip: JSZip, path: string): Promise<Document> {
  return parseXml(await zip.file(path)!.async('string'));
}

function write(zip: JSZip, path: string, content: string | Uint8Array, date: Date): void {
  zip.file(path, content, { createFolders: false, date });
}

async function moveFile(zip: JSZip, from: string, to: string): Promise<void> {
  const file = zip.file(from)!;
  const content = await file.async('uint8array');
  delete zip.files[from];
  write(zip, to, content, file.date);
}

/** Give the part stored as `from` the name `to`, which is free. */
async function movePart(zip: JSZip, from: string, to: string): Promise<void> {
  await moveFile(zip, from, to);

  for (const path of Object.keys(zip.files).filter((name) => /(?:^|\/)_rels\/[^/]*\.rels$/iu.test(name))) {
    const owner = ownerOf(path);
    const document = await readXml(zip, path);
    let changed = false;
    for (const relationship of relationshipsIn(document)) {
      const target = internalTarget(relationship);
      if (!target) continue;
      if (sameName(resolvePartPath(owner, target), from)) {
        relationship.setAttribute('Target', posix.relative(posix.dirname(owner), to));
        changed = true;
      } else if (sameName(owner, from) && !target.startsWith('/')) {
        // The part's own relative targets start from its folder.
        const fromRoot = posix.join(posix.dirname(from), target);
        relationship.setAttribute('Target', posix.relative(posix.dirname(to), fromRoot));
        changed = true;
      }
    }
    if (changed) write(zip, path, serializer.serializeToString(document), zip.file(path)!.date);
    if (sameName(owner, from)) await moveFile(zip, path, relationshipsPartPath(to));
  }

  const types = await readXml(zip, CONTENT_TYPES_PATH);
  const overrides = Array.from(types.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Override'));
  const overrideOf = (path: string) => overrides.find((entry) => sameName(entry.getAttribute('PartName') ?? '', `/${path}`));
  // An entry for a part that does not exist would now describe this one.
  const stale = overrideOf(to);
  stale?.parentNode?.removeChild(stale);
  let own = overrideOf(from);
  if (!own) {
    // Declared by its extension, which the new name can change.
    const extension = posix.extname(from).slice(1);
    const byExtension = Array.from(types.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Default'))
      .find((entry) => sameName(entry.getAttribute('Extension') ?? '', extension));
    const root = types.documentElement!;
    own = types.createElementNS(CONTENT_TYPES_NS, root.prefix ? `${root.prefix}:Override` : 'Override');
    own.setAttribute('ContentType', byExtension?.getAttribute('ContentType') ?? 'application/xml');
    root.appendChild(own);
  }
  own.setAttribute('PartName', `/${to}`);
  write(zip, CONTENT_TYPES_PATH, serializer.serializeToString(types), zip.file(CONTENT_TYPES_PATH)!.date);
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
  return path ? relationshipsIn(await readXml(zip, path)) : [];
}

/** The stored name of the part that a relationship of the main document names as this kind. */
async function relatedPart(
  zip: JSZip, relationships: readonly Element[], [usual, type, rootName]: typeof PARTS[number],
): Promise<string | undefined> {
  for (const relationship of relationships) {
    const target = internalTarget(relationship);
    if (!target || !relationship.getAttribute('Type')?.endsWith(type)) continue;
    const path = storedName(zip, resolvePartPath(MAIN_DOCUMENT, target));
    if (!path) continue;
    // A relationship can name some other kind of part by mistake.
    if (path === usual || (await readXml(zip, path)).documentElement?.localName === rootName) return path;
  }
  return undefined;
}

/** `input` with its notes and comments parts at the usual paths; the same buffer if they are. */
export async function withConventionalPartPaths(input: Buffer): Promise<Buffer> {
  try {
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
  } catch (error) {
    // The comparison reports XML it cannot parse with an error of its own.
    if (!(error instanceof XmlPartParseError) && !isUnattributedXmlParseError(error)) throw error;
    return input;
  }
}

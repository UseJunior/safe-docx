/**
 * The document settings part a package's main document relationship selects.
 *
 * A reader finds the settings part through the main document's relationship
 * of type `.../relationships/settings`, not by the usual name
 * `word/settings.xml`: a part at that name with no relationship selecting it
 * is not the document's settings, and a package with no such relationship has
 * none. A target resolves from the main document's folder (`word/`), or from
 * the package root when it starts with `/`, as Open Packaging Conventions
 * relationship targets do, and names the stored part whose name matches it
 * ignoring ASCII case, as part names compare. Every reader of a header/footer display switch
 * goes through here, so the switch the comparison writes
 * (`alignEvenAndOddHeaders`) is the one every page check reads (#1665).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1665
 */

import { DocxArchive, parseXml, posix } from '@usejunior/docx-core';

const PACKAGE_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const SETTINGS_RELATIONSHIP_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';
export const DOCUMENT_RELATIONSHIPS_PATH = 'word/_rels/document.xml.rels';

/** The settings part the main document's relationships select, or null when none does. */
export function selectedSettingsPath(relationshipsXml: string | null | undefined): string | null {
  if (!relationshipsXml) return null;
  const relationship = Array.from(
    parseXml(relationshipsXml).getElementsByTagNameNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship'),
  ).find((element) => element.getAttribute('Type') === SETTINGS_RELATIONSHIP_TYPE &&
    element.getAttribute('TargetMode') !== 'External');
  const target = relationship?.getAttribute('Target');
  if (!target) return null;
  const path = target.startsWith('/')
    ? posix.normalize(target)
    : posix.normalize(posix.join('word', target));
  return path.replace(/^\/+/u, '');
}

/** The stored entry whose part name matches `path` ignoring ASCII case, if any. */
export function storedPartPath(entries: readonly string[], path: string): string | undefined {
  const lower = path.toLowerCase();
  return entries.find((entry) => entry === path) ?? entries.find((entry) => entry.toLowerCase() === lower);
}

/**
 * The stored settings part the package selects: its entry name as stored, or
 * the relationship's spelling when no entry matches; null when none is selected.
 */
export async function selectedSettingsEntry(archive: Pick<DocxArchive, 'getFile' | 'listFiles'>): Promise<string | null> {
  const path = selectedSettingsPath(await archive.getFile(DOCUMENT_RELATIONSHIPS_PATH));
  return path === null ? null : storedPartPath(archive.listFiles(), path) ?? path;
}

/** The selected settings part's XML, or null when the package selects none or it is missing. */
export async function readSettingsXml(archive: Pick<DocxArchive, 'getFile' | 'listFiles'>): Promise<string | null> {
  const path = await selectedSettingsEntry(archive);
  return path === null ? null : archive.getFile(path);
}

/** The selected settings part's XML from a map of package parts by path. */
export function settingsXmlFromParts(parts: Readonly<Record<string, string | undefined>>): string | null {
  const path = selectedSettingsPath(parts[DOCUMENT_RELATIONSHIPS_PATH]);
  if (path === null) return null;
  const stored = storedPartPath(Object.keys(parts), path);
  return stored === undefined ? null : parts[stored] ?? null;
}

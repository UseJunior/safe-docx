/**
 * The document settings part a package's main document relationship selects.
 *
 * The settings part is found through the main document's relationship of type
 * `.../relationships/settings` (the Document Settings part of ECMA-376 Part
 * 1), not by its usual name `word/settings.xml`. A target is resolved from the
 * main document's folder (`word/`), or from the package root when it starts
 * with `/`, as Open Packaging Conventions relationship targets are. Every
 * reader of a header/footer display switch goes through here, so the switch
 * the comparison writes (`alignEvenAndOddHeaders`) is the one every page check
 * reads (#1665).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1665
 */

import { parseXml, posix } from '@usejunior/docx-core';

const PACKAGE_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const SETTINGS_RELATIONSHIP_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';
export const DOCUMENT_RELATIONSHIPS_PATH = 'word/_rels/document.xml.rels';
export const DEFAULT_SETTINGS_PATH = 'word/settings.xml';

/** Where a package's settings part is, and whether a relationship names it. */
export interface SettingsPartLocation {
  path: string;
  /** True when the main document's relationships select the part; false for the usual name with no relationship. */
  related: boolean;
}

/** Locate the settings part from the main document's relationships part. */
export function settingsPartLocation(relationshipsXml: string | null | undefined): SettingsPartLocation {
  if (relationshipsXml) {
    const relationship = Array.from(
      parseXml(relationshipsXml).getElementsByTagNameNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship'),
    ).find((element) => element.getAttribute('Type') === SETTINGS_RELATIONSHIP_TYPE &&
      element.getAttribute('TargetMode') !== 'External');
    const target = relationship?.getAttribute('Target');
    if (target) {
      const path = target.startsWith('/')
        ? posix.normalize(target)
        : posix.normalize(posix.join('word', target));
      return { path: path.replace(/^\/+/u, ''), related: true };
    }
  }
  return { path: DEFAULT_SETTINGS_PATH, related: false };
}

/** The selected settings part's XML, or null when the package has none. */
export async function readSettingsXml(archive: { getFile(path: string): Promise<string | null> }): Promise<string | null> {
  return archive.getFile(settingsPartLocation(await archive.getFile(DOCUMENT_RELATIONSHIPS_PATH)).path);
}

/** The selected settings part's XML from a map of package parts by path. */
export function settingsXmlFromParts(parts: Readonly<Record<string, string | undefined>>): string | null {
  return parts[settingsPartLocation(parts[DOCUMENT_RELATIONSHIPS_PATH]).path] ?? null;
}

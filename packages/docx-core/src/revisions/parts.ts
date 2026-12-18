import { DocxZip } from '../primitives/zip.js';
import { auditSectPr } from '../primitives/sectPrAudit.js';
import { parseXml } from '../primitives/xml.js';
import { resolveDocxPartPaths, type DocxPartPaths } from '../primitives/part-paths.js';

export const REVISION_STORY_PART_PATHS = [
  'word/footnotes.xml',
  'word/endnotes.xml',
  'word/comments.xml',
  'word/glossary/document.xml',
] as const;

export const REVISION_SIDE_PART_PATHS = [
  'word/comments.xml',
  'word/commentsExtended.xml',
  'word/people.xml',
  'word/footnotes.xml',
  'word/endnotes.xml',
] as const;

/**
 * The revision-bearing side stories of a package whose parts were resolved
 * through relationships: notes, comments and the glossary document, at the
 * names the main document's relationships give them.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1645
 */
export function revisionStoryPartPathsFor(paths: DocxPartPaths): string[] {
  return [paths.footnotes, paths.endnotes, paths.comments, paths.glossary];
}

export const NUMBERED_HEADER_FOOTER_RE = /^word\/(?:header|footer)\d*\.xml$/;

export function isRevisionHeaderFooterPart(path: string): boolean {
  return NUMBERED_HEADER_FOOTER_RE.test(path);
}

/** Preserve the legacy filename-based synchronous inventory for callers. */
export function enumerateRevisionStoryPartPaths(zip: DocxZip): string[] {
  const paths = new Set<string>(REVISION_STORY_PART_PATHS);
  for (const entry of zip.listFiles()) {
    if (isRevisionHeaderFooterPart(entry)) paths.add(entry);
  }
  return [...paths].sort();
}

/**
 * Enumerate revision-bearing side stories. Header/footer membership is
 * relationship-selected, never inferred from allocation filenames, so orphan
 * parts remain untouched.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.3
 * @see https://github.com/UseJunior/safe-docx/issues/998
 */
export async function enumerateSelectedRevisionStoryPartPaths(zip: DocxZip): Promise<string[]> {
  const paths = new Set<string>(revisionStoryPartPathsFor(await resolveDocxPartPaths(zip)));
  for (const partPath of await enumerateSelectedHeaderFooterPartPaths(zip)) paths.add(partPath);
  return [...paths].sort();
}

/** Enumerate only relationship-selected physical header/footer parts. */
export async function enumerateSelectedHeaderFooterPartPaths(zip: DocxZip): Promise<string[]> {
  const paths = new Set<string>();
  const parts = await resolveDocxPartPaths(zip);
  const documentXml = await zip.readTextOrNull(parts.document);
  const relationshipsXml = await zip.readTextOrNull(parts.documentRels);
  if (documentXml) {
    const audit = auditSectPr(documentXml, relationshipsXml, undefined, parts.document);
    for (const binding of audit.bindings) {
      if (zip.hasFile(binding.targetPath)) paths.add(binding.targetPath);
    }
  }
  return [...paths].sort();
}

/** Read supported revision side stories, retaining optional-part parse tolerance. */
export async function getSidePartRevisionSeedDocs(archive: DocxZip | Buffer): Promise<Document[]> {
  const docs: Document[] = [];
  let zip: DocxZip;
  try {
    zip = archive instanceof DocxZip ? archive : await DocxZip.load(archive);
  } catch {
    return docs;
  }
  for (const partPath of await enumerateSelectedRevisionStoryPartPaths(zip)) {
    if (!zip.hasFile(partPath)) continue;
    try {
      const xml = await zip.readTextOrNull(partPath);
      if (xml) docs.push(parseXml(xml));
    } catch {
      // A malformed optional story must not block unrelated tracked edits.
    }
  }
  return docs;
}

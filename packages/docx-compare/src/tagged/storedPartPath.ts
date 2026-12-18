import type { DocxArchive } from '@usejunior/docx-core';

/**
 * Return the stored ZIP name for a relationship target, preferring an exact match.
 */
export function storedEntry(archive: DocxArchive, path: string): string | undefined {
  if (archive.hasFile(path)) return path;
  const lower = path.toLowerCase();
  return archive.listFiles().find((entry) => entry.toLowerCase() === lower);
}

import { DocxArchive } from '@usejunior/docx-core';
import { removeGoBackBookmarks } from './goBackBookmark.js';
import { withRevisedStyleIds } from './sharedStyleIds.js';

/**
 * Both documents as they are compared: without Word's `_GoBack` bookmark, and
 * with the revised document's id for each style. A document that needs neither
 * is returned as the same buffer. Every check that holds a redline against its
 * inputs reads them through this function too.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2116
 * @see https://github.com/UseJunior/safe-docx/issues/2156
 */
export async function prepareInputs(original: Buffer, revised: Buffer): Promise<{ original: Buffer; revised: Buffer }> {
  // Opened once for both steps.
  const archives = await Promise.all([DocxArchive.load(original), DocxArchive.load(revised)]) as [DocxArchive, DocxArchive];
  const [originalHadOne, revisedHadOne] = await removeGoBackBookmarks(archives);
  if (originalHadOne) original = await archives[0].save();
  if (revisedHadOne) revised = await archives[1].save();
  return { original: await withRevisedStyleIds(original, revised, archives), revised };
}

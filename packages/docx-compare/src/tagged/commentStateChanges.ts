import { DocxArchive, parseXml } from '@usejunior/docx-core';
import type { UnrepresentedChange } from '../compare-types.js';
import { pairComments } from './commentRenumberAlignment.js';
import { authorOf, insertionOf, removalOf, textOf } from './keptReplies.js';
import { sectionIndexOf } from './picturePayload.js';
import { idOf, THREAD_PART, wordElements } from './repeatedComments.js';
import { MAIN_STORY_PART, revisionStoryPartPaths } from './revisionMarkup.js';

/**
 * The comments that the revised document resolved or opened again. A redline
 * has one state for each comment, and Word has no tracked form for a change of
 * it.
 *
 * A thread is resolved as a whole, so a reply is left out when the state of
 * the comment it answers changed too. So is a comment that the redline shows
 * as deleted or added. A comment without a row is open.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2150
 */
export async function commentStateChanges(
  original: Buffer,
  revised: Buffer,
  document: Buffer,
  isOwn: (revision: Element) => boolean,
): Promise<UnrepresentedChange[]> {
  // A package names its parts in plain bytes, so most documents need no unpacking.
  if (![original, revised].some((input) => new TextDecoder('latin1').decode(input).includes(THREAD_PART))) return [];
  const pairs = await pairComments(await DocxArchive.load(original), await DocxArchive.load(revised));
  if (!pairs) return [];
  const isResolved = (side: typeof pairs.original, id: string) => side.rows.get(id)?.isResolved ?? false;
  // The redline names a comment that both documents have by its number in the original.
  const changed = new Map([...pairs.partners]
    .filter(([revisedId, originalId]) => isResolved(pairs.original, originalId) !== isResolved(pairs.revised, revisedId))
    .map(([revisedId, originalId]) => [originalId, revisedId]));
  if (changed.size === 0) return [];

  const changes: UnrepresentedChange[] = [];
  const seen = new Set<string>();
  const archive = await DocxArchive.load(document);
  for (const partPath of await revisionStoryPartPaths(archive)) {
    const xml = await archive.getFile(partPath);
    if (!xml?.includes('commentReference')) continue;
    for (const reference of wordElements(parseXml(xml), 'commentReference')) {
      const id = idOf(reference);
      const revisedId = changed.get(id);
      if (revisedId === undefined || seen.has(id) || changed.has(pairs.original.rows.get(id)?.answers ?? '')) continue;
      seen.add(id);
      if ([removalOf(reference), insertionOf(reference)].some((revision) => revision && isOwn(revision))) continue;
      const comment = pairs.original.comments.get(id)!;
      changes.push({
        scope: 'comment', kind: 'changed', sectionIndex: partPath === MAIN_STORY_PART ? sectionIndexOf(reference) : 0,
        comment: { partPath, id, author: authorOf(comment), text: textOf(comment), resolved: isResolved(pairs.revised, revisedId) },
      });
    }
  }
  return changes;
}

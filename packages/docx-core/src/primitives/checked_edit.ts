import type { RevisionContext } from '../revisions/emit.js';
import type { DocxDocument } from './document.js';
import { assertRevisionFidelity, RevisionFidelityViolation, type RevisionFidelityOptions } from './revision_fidelity.js';

/**
 * An edit as a function of the document it changes. It runs twice, once with a
 * revision context and once without, so it must change nothing but the document
 * and the context it is given.
 */
export type DocumentEdit<T> = (doc: DocxDocument, ctx: RevisionContext | undefined) => T | Promise<T>;

export interface CheckedEdit<T> {
  /** The tracked copy that passed the check. */
  doc: DocxDocument;
  /** What the edit returned when it made that copy. */
  result: T;
}

/**
 * Make a tracked edit and check it. The edit is applied to one copy of the
 * document with tracking and to another without. Reject All of the tracked copy
 * must read as the document did before, and Accept All as the plain copy does.
 *
 * Returns the tracked copy. The document passed in is never changed, and the
 * identifiers the edit used are taken from `ctx` only when the check passes.
 *
 * @throws RevisionFidelityViolation when a comparison fails, or when the edit
 *   can be made with tracking but not without. An error from the tracked edit
 *   itself is passed on as it is.
 */
export async function applyCheckedEdit<T>(
  doc: DocxDocument,
  ctx: RevisionContext,
  edit: DocumentEdit<T>,
  options: Pick<RevisionFidelityOptions, 'enabled' | 'storyPaths'> = {},
): Promise<CheckedEdit<T>> {
  const tracked = doc.fork();
  const trackedCtx: RevisionContext = { ...ctx, idState: structuredClone(ctx.idState) };
  const result = await edit(tracked, trackedCtx);

  if (options.enabled !== false) {
    const intended = doc.fork();
    try {
      await edit(intended, undefined);
    } catch {
      throw new RevisionFidelityViolation([{
        side: 'accept',
        part: 'package',
        location: 'intended-projection',
        expected: 'a valid untracked edit',
        actual: 'could not apply the edit without tracking',
      }]);
    }
    assertRevisionFidelity({
      source: await doc.getRevisionFidelityParts(),
      intended: await intended.getRevisionFidelityParts(),
      output: await tracked.getRevisionFidelityParts(),
    }, { storyPaths: options.storyPaths });
  }

  Object.assign(ctx.idState, trackedCtx.idState);
  return { doc: tracked, result };
}

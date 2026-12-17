import type { EditOperation } from './types.js';

/** Index edits within one story. An insertion or table anchor is not an edited paragraph. */
export function indexSourceEdits(operations: readonly EditOperation[]): ReadonlyMap<string, EditOperation> {
  const edits = new Map<string, EditOperation>();
  for (const operation of operations) {
    if (!('id' in operation)) continue;
    // Explicit replacements and deletions take precedence. Otherwise the
    // first inline edit wins, matching the original per-paragraph search.
    if (operation.kind !== 'inline-edit' || !edits.has(operation.id)) edits.set(operation.id, operation);
  }
  return edits;
}

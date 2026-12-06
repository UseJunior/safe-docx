const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * The footnote/endnote entry types Word reserves (ECMA-376 Part 1, ST_FtnEdn):
 * the separator, the continuation separator and the continuation notice. No
 * citation points at them and settings.xml names them by id, so they are
 * never compared, renumbered or dropped as user notes.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.18.33
 */
export const RESERVED_NOTE_TYPES: ReadonlySet<string> = new Set([
  'separator',
  'continuationSeparator',
  'continuationNotice',
]);

/** Whether a w:footnote / w:endnote entry is one of the reserved types. */
export function isReservedNoteEntry(entry: Element): boolean {
  return RESERVED_NOTE_TYPES.has(entry.getAttributeNS(W, 'type') ?? '');
}

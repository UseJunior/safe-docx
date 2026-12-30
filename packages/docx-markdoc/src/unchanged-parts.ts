/** The certificate's check that an edit changed no part of the package but the ones it edits. */

import JSZip from 'jszip';
import { OOXML, parseXml, serializeXml } from '@usejunior/docx-core';

/** The ids of the notes of one kind that a body refers to. */
function referencedNoteIds(body: Document, kind: string): Set<string> {
  return new Set(Array.from(body.getElementsByTagNameNS(OOXML.W_NS, `${kind}Reference`), (reference) => reference.getAttributeNS(OOXML.W_NS, 'id') ?? ''));
}

/**
 * The text a notes part must have in the clean document: the source's, without
 * the notes whose last reference the edits removed. Null when no note goes.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2185
 */
function notesWithoutRemoved(sourceNotes: string, sourceBody: Document, cleanBody: Document): string | null {
  const kind = /<(?:\w+:)?(footnote|endnote)s[\s>]/u.exec(sourceNotes)?.[1];
  if (!kind) return null;
  const before = referencedNoteIds(sourceBody, kind);
  const after = referencedNoteIds(cleanBody, kind);
  const notes = parseXml(sourceNotes);
  const removed = Array.from(notes.getElementsByTagNameNS(OOXML.W_NS, kind)).filter((note) => {
    const id = note.getAttributeNS(OOXML.W_NS, 'id') ?? '';
    return ['', 'normal'].includes(note.getAttributeNS(OOXML.W_NS, 'type') ?? '') && before.has(id) && !after.has(id);
  });
  for (const note of removed) note.parentNode?.removeChild(note);
  return removed.length > 0 ? serializeXml(notes) : null;
}

/** Whether every part but the body and the edited stories is the source's, except for the notes that went with their last reference. */
export async function unchangedPartsEqual(source: Buffer, clean: Buffer, editedStoryParts: ReadonlySet<string> = new Set()): Promise<boolean> {
  const [a, b] = await Promise.all([JSZip.loadAsync(source), JSZip.loadAsync(clean)]);
  const [sourceBody, cleanBody] = await Promise.all([a, b].map(async (zip) => parseXml(await zip.file('word/document.xml')!.async('string'))));
  const names = new Set([...Object.keys(a.files), ...Object.keys(b.files)]);
  for (const name of names) {
    if (name === 'word/document.xml' || editedStoryParts.has(name)) continue;
    const left = a.file(name);
    const right = b.file(name);
    if (!left || !right) return false;
    if (/notes[^/]*\.xml$/iu.test(name)) {
      const expected = notesWithoutRemoved(await left.async('string'), sourceBody!, cleanBody!);
      if (expected !== null) {
        if (serializeXml(parseXml(await right.async('string'))) !== expected) return false;
        continue;
      }
    }
    const [leftBytes, rightBytes] = await Promise.all([left.async('uint8array'), right.async('uint8array')]);
    if (leftBytes.length !== rightBytes.length) return false;
    for (let i = 0; i < leftBytes.length; i += 1) if (leftBytes[i] !== rightBytes[i]) return false;
  }
  return true;
}

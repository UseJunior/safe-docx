/** The certificate's check that an edit changed no part of the package but the ones it edits. */

import JSZip from 'jszip';
import { DocxZip, OOXML, parseXml, resolveDocxPartPaths, serializeXml } from '@usejunior/docx-core';

/** An id as a number: `02` names note 2. */
const noteId = (element: Element): number => Number.parseInt(element.getAttributeNS(OOXML.W_NS, 'id') ?? '', 10);

/** The ids of the notes of one kind that a body refers to. */
function referencedNoteIds(body: Document, kind: string): Set<number> {
  return new Set(Array.from(body.getElementsByTagNameNS(OOXML.W_NS, `${kind}Reference`), noteId).filter((id) => !Number.isNaN(id)));
}

/**
 * The text a notes part must have in the clean document: the source's, without
 * the notes whose last reference the edits removed. Null when no note goes.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2185
 */
function notesWithoutRemoved(kind: string, sourceNotes: string, sourceBody: Document, cleanBody: Document): string | null {
  const before = referencedNoteIds(sourceBody, kind);
  const after = referencedNoteIds(cleanBody, kind);
  if (Array.from(before).every((id) => after.has(id))) return null;
  const notes = parseXml(sourceNotes);
  const removed = Array.from(notes.getElementsByTagNameNS(OOXML.W_NS, kind)).filter((note) =>
    ['', 'normal'].includes(note.getAttributeNS(OOXML.W_NS, 'type') ?? '') && before.has(noteId(note)) && !after.has(noteId(note)));
  for (const note of removed) note.parentNode?.removeChild(note);
  return removed.length > 0 ? serializeXml(notes) : null;
}

/** Whether every part but the body and the edited stories is the source's, except for the notes that went with their last reference. */
export async function unchangedPartsEqual(source: Buffer, clean: Buffer, editedStoryParts: ReadonlySet<string> = new Set()): Promise<boolean> {
  const [a, b] = await Promise.all([JSZip.loadAsync(source), JSZip.loadAsync(clean)]);
  const [sourceZip, cleanZip] = await Promise.all([DocxZip.load(source), DocxZip.load(clean)]);
  const paths = await resolveDocxPartPaths(sourceZip);
  const noteKinds = new Map([[paths.footnotes, 'footnote'], [paths.endnotes, 'endnote']]);
  const [sourceBody, cleanBody] = await Promise.all([sourceZip, cleanZip].map(async (zip) => parseXml(await zip.readText('word/document.xml'))));
  const names = new Set([...Object.keys(a.files), ...Object.keys(b.files)]);
  for (const name of names) {
    if (name === 'word/document.xml' || editedStoryParts.has(name)) continue;
    const left = a.file(name);
    const right = b.file(name);
    if (!left || !right) return false;
    const kind = noteKinds.get(name);
    if (kind) {
      const expected = notesWithoutRemoved(kind, await sourceZip.readText(name), sourceBody!, cleanBody!);
      if (expected !== null) {
        if (serializeXml(parseXml(await cleanZip.readText(name))) !== expected) return false;
        continue;
      }
    }
    const [leftBytes, rightBytes] = await Promise.all([left.async('uint8array'), right.async('uint8array')]);
    if (leftBytes.length !== rightBytes.length) return false;
    for (let i = 0; i < leftBytes.length; i += 1) if (leftBytes[i] !== rightBytes[i]) return false;
  }
  return true;
}

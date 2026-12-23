/**
 * The single definition of how run content contributes to a paragraph's
 * raw-offset coordinate space.
 *
 * `getParagraphText` is the definition of that space: paragraph editing
 * (`replaceParagraphTextRange`), run splitting, comment range metadata,
 * footnote reference insertion, the document view's footnote markers,
 * `read_file`'s comment-marker run lengths and table cell text (but see
 * issue #2046) are all expressed in it. Each of those walkers used to decide for itself which run
 * content elements count and how much, so a change to one (for example letting
 * a `w:sym` glyph count as a character) would have left the others addressing
 * different characters. Every raw-offset walker named in issue #1045 now asks
 * this module, and keeps only its own context rules (field-code suppression,
 * tracked-deletion handling, story boundaries). Projections that are not
 * paragraph raw offsets (comment and footnote body text, the run-in heading
 * detector's header text) keep their own `w:t` walks.
 *
 * A `w:sym` symbol character (a Wingdings checkbox, a bullet) occupies one
 * character: the glyph's character as `symbolRunCoordinateCharacter` resolves
 * it. Word renders it as a character, so it is visible in the paragraph text,
 * searchable, and addressable by an edit like any other character.
 *
 * Word stores an emoji in `mc:AlternateContent`, with the character as a
 * `w:t` in its fallback. That character is visible text too, so the length of
 * an element outside the WordprocessingML namespace is the length of the text
 * inside it. A text box stored the same way holds paragraphs of its own, whose
 * text belongs to them, so it has no length here.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
 * @see https://github.com/UseJunior/safe-docx/issues/1045
 * @see https://github.com/UseJunior/safe-docx/issues/1046
 * @see https://github.com/UseJunior/safe-docx/issues/797
 * @see https://github.com/UseJunior/safe-docx/issues/2000
 */

import { OOXML, W } from './namespaces.js';
import { SYM_LOCAL_NAME, symbolRunCoordinateCharacter } from './symbol_run_content.js';

/**
 * The text a run content element contributes to the paragraph's raw-offset
 * coordinate space: the element's text for `w:t`, `\t` for `w:tab`, `\n` for
 * `w:br`, the glyph's character for `w:sym`. Returns `null` for an element
 * that contributes no characters (run properties, field markers, note and
 * comment references, drawings). It also returns `null` for an element outside
 * the WordprocessingML namespace, whose text sits in the elements inside it:
 * {@link runContentVisibleLength} adds those up.
 *
 * An empty `w:t` returns `''`, not `null`: it is a text-carrying element with
 * no characters, which walkers that track field-result provenance still treat
 * as text.
 */
export function runContentVisibleText(element: Element): string | null {
  if (element.namespaceURI !== OOXML.W_NS) return null;
  switch (element.localName) {
    case W.t:
      return element.textContent ?? '';
    case W.tab:
      return '\t';
    case W.br:
      return '\n';
    case SYM_LOCAL_NAME:
      return symbolRunCoordinateCharacter(element) ?? null;
    default:
      return null;
  }
}

/**
 * The number of raw-offset characters a run content element occupies: the
 * length of {@link runContentVisibleText}, or 0 for zero-width content. An
 * element outside the WordprocessingML namespace has the length of the text
 * inside it, except the text of nested runs and paragraphs, which count for
 * themselves.
 */
export function runContentVisibleLength(element: Element): number {
  const text = runContentVisibleText(element);
  if (text !== null) return text.length;
  return element.namespaceURI === OOXML.W_NS ? 0 : textLengthInside(element);
}

function textLengthInside(element: Element): number {
  let length = 0;
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== 1) continue;
    const child = node as Element;
    if (child.namespaceURI === OOXML.W_NS && (child.localName === W.p || child.localName === W.r)) continue;
    length += runContentVisibleText(child)?.length ?? textLengthInside(child);
  }
  return length;
}

/**
 * The closed paragraph-layout vocabulary: the alignments and indents a
 * `{% paragraph-layout %}` tag and a style profile's named paragraph style
 * (`paragraphStyles`) both take. A leaf module, so the style profile and the
 * grammar read one list without importing each other.
 */

/**
 * `{% paragraph-layout align="…" %}` values: the paragraph's own alignment, in place of
 * the profile's body alignment (justified by default).
 */
export const PARAGRAPH_LAYOUT_ALIGNMENTS = ['left', 'center', 'right', 'justify'] as const;
export type ParagraphLayoutAlignment = (typeof PARAGRAPH_LAYOUT_ALIGNMENTS)[number];
/**
 * `{% paragraph-layout indent-left="…" %}` values, in inches from the left margin: where
 * every line of the paragraph starts (with `indent-hanging`, every line but
 * the first).
 */
export const PARAGRAPH_LAYOUT_LEFT_INDENTS = ['0.25', '0.5', '0.75', '1', '1.25', '1.5', '1.75', '2'] as const;
/**
 * `{% paragraph-layout indent-first="…" %}` values, in inches: how far the first line
 * starts to the right of the others (`w:ind w:firstLine`), the usual first-line
 * indent of a legal body paragraph. It cannot be combined with `indent-hanging`.
 */
export const PARAGRAPH_LAYOUT_FIRST_LINE_INDENTS = ['0.25', '0.5', '0.75', '1', '1.25', '1.5', '1.75', '2'] as const;
/**
 * `{% paragraph-layout indent-hanging="…" %}` values, in inches: how far the first line
 * starts to the left of the others. It needs an `indent-left` at least as
 * large, so the first line never starts in the margin.
 */
export const PARAGRAPH_LAYOUT_HANGING_INDENTS = ['0.25', '0.5', '0.75', '1', '1.25', '1.5', '1.75', '2'] as const;

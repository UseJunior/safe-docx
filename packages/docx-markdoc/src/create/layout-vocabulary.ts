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
/**
 * `{% paragraph-layout tabs="…" %}` tab stop positions, in inches from the left
 * margin (`w:tab w:pos`, which is measured from the margin too): 0.25 to 7.5 in
 * steps of 0.25, wide enough for a right stop at the right margin of a
 * Letter or A4 page with any common margins.
 */
export const PARAGRAPH_LAYOUT_TAB_POSITIONS: readonly string[] = Array.from({ length: 30 }, (_, index) => String((index + 1) / 4));
/**
 * Tab stop alignments (`w:tab w:val`, ST_TabJc): text after the TAB starts at a
 * `left` stop, is centred on a `center` stop, ends at a `right` stop, or has
 * its decimal point on a `decimal` stop.
 */
export const PARAGRAPH_LAYOUT_TAB_ALIGNMENTS = ['left', 'center', 'right', 'decimal'] as const;
export type ParagraphLayoutTabAlignment = (typeof PARAGRAPH_LAYOUT_TAB_ALIGNMENTS)[number];
/**
 * Tab stop leaders (`w:tab w:leader`, ST_TabTlc): the character that fills the
 * space a TAB spans up to the stop. `none` is the default and is not written.
 */
export const PARAGRAPH_LAYOUT_TAB_LEADERS = ['none', 'dot', 'hyphen', 'underscore'] as const;
export type ParagraphLayoutTabLeader = (typeof PARAGRAPH_LAYOUT_TAB_LEADERS)[number];
/** One tab stop of `tabs`: its position in inches as the list writes it ("6.5"), its alignment and its leader. */
export type ParagraphLayoutTabStop = { position: string; align: ParagraphLayoutTabAlignment; leader: ParagraphLayoutTabLeader };

/** OOXML tab-stop words that are not values here, and what to write instead, for an error to name. */
const TAB_WORD_HINTS: Readonly<Record<string, string>> = {
  start: 'w:tab w:val="start" is "left"',
  end: 'w:tab w:val="end" is "right"',
  num: 'a list tab stop (w:val="num") is set by the list, not by tabs',
  bar: 'a bar tab (w:val="bar") is not supported',
  clear: 'a clear stop (w:val="clear") is not supported: a paragraph\'s stops are added to its style\'s',
  middleDot: 'the middleDot leader is not supported; use "dot"',
  heavy: 'the heavy leader is not supported; use "underscore"',
  underline: 'the leader is "underscore"',
  dots: 'the leader is "dot"',
  dash: 'the leader is "hyphen"',
};

/**
 * Parse a `tabs` value: tab stops separated by commas, each written as its
 * position in inches, its alignment and an optional leader, separated by
 * spaces (`"3 center, 6.5 right dot"`). Positions come from
 * {@link PARAGRAPH_LAYOUT_TAB_POSITIONS} and rise strictly from one stop to the
 * next. Returns the stops, or a message saying what is wrong with the first
 * stop that does not parse (a position in twips is named as its inches).
 */
export function parseParagraphLayoutTabs(value: string): ParagraphLayoutTabStop[] | string {
  const written = value.split(',').map((part) => part.trim());
  if (written.length === 0 || written.every((part) => part === '')) return 'it lists no tab stop';
  const stops: ParagraphLayoutTabStop[] = [];
  for (const [index, part] of written.entries()) {
    const words = part.split(/\s+/u).filter(Boolean);
    const where = `tab stop ${index + 1} ${JSON.stringify(part)}`;
    if (words.length < 2 || words.length > 3) return `${where} must be a position, an alignment and an optional leader, such as "6.5 right dot"`;
    const [position, align, leader = 'none'] = words as [string, string, string?];
    if (!PARAGRAPH_LAYOUT_TAB_POSITIONS.includes(position)) {
      const inches = /^\d+$/u.test(position) ? String(Number(position) / 1440) : undefined;
      const reading = inches !== undefined && PARAGRAPH_LAYOUT_TAB_POSITIONS.includes(inches) ? `; ${position} twips is "${inches}"` : '';
      return `${where} has position ${JSON.stringify(position)}; a position is in inches from the left margin, 0.25 to 7.5 in steps of 0.25${reading}`;
    }
    if (!(PARAGRAPH_LAYOUT_TAB_ALIGNMENTS as readonly string[]).includes(align)) {
      const hint = TAB_WORD_HINTS[align];
      return `${where} has alignment ${JSON.stringify(align)}; an alignment is ${PARAGRAPH_LAYOUT_TAB_ALIGNMENTS.map((word) => `"${word}"`).join(', ')}${hint ? `; ${hint}` : ''}`;
    }
    if (!(PARAGRAPH_LAYOUT_TAB_LEADERS as readonly string[]).includes(leader)) {
      const hint = TAB_WORD_HINTS[leader];
      return `${where} has leader ${JSON.stringify(leader)}; a leader is ${PARAGRAPH_LAYOUT_TAB_LEADERS.map((word) => `"${word}"`).join(', ')}${hint ? `; ${hint}` : ''}`;
    }
    const previous = stops.at(-1);
    if (previous && Number(previous.position) >= Number(position)) return `${where} is not to the right of the stop before it at ${previous.position}; list the stops from left to right, one per position`;
    stops.push({ position, align: align as ParagraphLayoutTabAlignment, leader: leader as ParagraphLayoutTabLeader });
  }
  return stops;
}

/** Tab stops written back as a `tabs` value, the leader left out when it is `none`: the canonical spelling `pull` writes. */
export function formatParagraphLayoutTabs(stops: readonly ParagraphLayoutTabStop[]): string {
  return stops.map((stop) => [stop.position, stop.align, ...(stop.leader === 'none' ? [] : [stop.leader])].join(' ')).join(', ');
}

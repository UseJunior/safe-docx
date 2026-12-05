// Inline formatting tag emission for run-level formatting visibility in TOON output.
//
// Adds <b>, <i>, <u>, <highlighting>, <font>, and <a href="..."> tags around runs that
// deviate from baselines. Annotation bodies (comments, footnotes) may also ask for
// <smallcaps>, see `emitFormattingTags`. BIU uses a document-wide char-weighted modal baseline.
// Font properties (color, size, face) use paragraph-local baselines.
// When >=60% of non-header body chars share the same tuple/value, that becomes the
// suppressed baseline and only deviating runs get tags.

import { HIGHLIGHT_TAG, SMALL_CAPS_TAG } from './semantic_tags.js';
import type { RunFormatting } from './styles.js';

// ── Formatting mode ─────────────────────────────────────────────────

/**
 * Controls formatting tag emission behaviour.
 *
 * - `compact` — 60% threshold suppression (default, current behavior)
 * - `full`   — all formatting emitted, no suppression (benchmark mode)
 * - `plain_text` — no formatting tags at all (future: fast text-only views)
 */
export type FormattingMode = 'compact' | 'full' | 'plain_text';

// ── Public types ─────────────────────────────────────────────────────

export type AnnotatedRun = {
  text: string;
  formatting: RunFormatting;
  hyperlinkUrl: string | null;
  charCount: number;
  isHeaderRun: boolean;
};

export type FormattingBaseline = {
  // Null when some body run leaves the member unresolved: the norm is unknown.
  bold: boolean | null;
  italic: boolean | null;
  underline: boolean | null;
  suppressed: boolean; // true when baseline covers >= 60% of body chars
};

export type FontBaseline = {
  /** Modal colour hex, or null when the modal run colour is automatic or unresolved. */
  modalColor: string | null;
  colorSuppressed: boolean;
  /** Modal size in points, or 0 when the modal run size is unresolved. */
  modalFontSizePt: number;
  fontSizeSuppressed: boolean;
  /** Modal font name, or '' when the modal run font is unresolved. */
  modalFontName: string;
  fontNameSuppressed: boolean;
};

// ── Baseline computation ─────────────────────────────────────────────

const SUPPRESSION_THRESHOLD = 0.60;

type FormattingKey = `${boolean | null}|${boolean | null}|${boolean | null}`;

function fmtKey(
  bold: boolean | null,
  italic: boolean | null,
  underline: boolean | null,
): FormattingKey {
  return `${bold}|${italic}|${underline}` as FormattingKey;
}

export function computeModalBaseline(
  runs: AnnotatedRun[],
  options?: { formattingMode?: FormattingMode },
): FormattingBaseline {
  const mode = options?.formattingMode ?? 'compact';

  // Only consider non-header body runs for baseline computation.
  const bodyRuns = runs.filter((r) => !r.isHeaderRun && r.charCount > 0);
  const totalChars = bodyRuns.reduce((sum, r) => sum + r.charCount, 0);

  if (totalChars === 0) {
    return { bold: false, italic: false, underline: false, suppressed: false };
  }

  // An unresolved member must not split the tuple mode and so change the
  // suppression of members that are resolved (#752). A member that any body
  // run leaves unresolved is dropped from the modal key and reported as null:
  // the paragraph norm for it is unknown, so suppression never hides a
  // resolved value of it, and an unresolved value is never emitted.
  const allResolve = (member: (r: AnnotatedRun) => boolean | null): boolean =>
    bodyRuns.every((r) => member(r) !== null);
  const keyBold = allResolve((r) => r.formatting.bold);
  const keyItalic = allResolve((r) => r.formatting.italic);
  const keyUnderline = allResolve((r) => r.formatting.underline);

  const comboCounts = new Map<FormattingKey, { chars: number; firstIdx: number }>();
  for (let i = 0; i < bodyRuns.length; i++) {
    const r = bodyRuns[i]!;
    const key = fmtKey(
      keyBold ? r.formatting.bold : null,
      keyItalic ? r.formatting.italic : null,
      keyUnderline ? r.formatting.underline : null,
    );
    const existing = comboCounts.get(key);
    if (existing) {
      existing.chars += r.charCount;
    } else {
      comboCounts.set(key, { chars: r.charCount, firstIdx: i });
    }
  }

  // Find modal combo. Tie-break by earliest run index.
  let bestKey: FormattingKey = fmtKey(false, false, false);
  let bestChars = 0;
  let bestIdx = Number.MAX_SAFE_INTEGER;

  for (const [key, { chars, firstIdx }] of comboCounts) {
    if (chars > bestChars || (chars === bestChars && firstIdx < bestIdx)) {
      bestKey = key;
      bestChars = chars;
      bestIdx = firstIdx;
    }
  }

  const [boldStr, italicStr, underlineStr] = bestKey.split('|');
  const parseBaselineBoolean = (value: string): boolean | null =>
    value === 'null' ? null : value === 'true';
  const bold = parseBaselineBoolean(boldStr!);
  const italic = parseBaselineBoolean(italicStr!);
  const underline = parseBaselineBoolean(underlineStr!);
  const suppressed = mode === 'compact' && bestChars / totalChars >= SUPPRESSION_THRESHOLD;

  return { bold, italic, underline, suppressed };
}

// ── Paragraph-local font baseline ───────────────────────────────────

/**
 * Character-weighted mode of one font property over a paragraph's body runs.
 * An unresolved value (`null`) is its own bucket rather than being dropped:
 * those runs still render in *some* font/size/colour, so excluding them would
 * make a minority of explicitly formatted runs look like the paragraph norm and
 * suppress their tags. When the unresolved bucket wins, `modal` is `null`.
 */
function computeModal<T extends string | number>(
  runs: AnnotatedRun[],
  extract: (r: AnnotatedRun) => T | null,
  mode: FormattingMode = 'compact',
): { modal: T | null; suppressed: boolean } {
  const bodyRuns = runs.filter((r) => !r.isHeaderRun && r.charCount > 0);
  const totalChars = bodyRuns.reduce((sum, r) => sum + r.charCount, 0);
  if (totalChars === 0) return { modal: null, suppressed: false };

  const counts = new Map<T | null, number>();
  for (const r of bodyRuns) {
    const val = extract(r);
    counts.set(val, (counts.get(val) ?? 0) + r.charCount);
  }

  let bestVal: T | null = null;
  let bestChars = 0;
  for (const [val, chars] of counts) {
    if (chars > bestChars) {
      bestVal = val;
      bestChars = chars;
    }
  }

  return {
    modal: bestVal,
    suppressed: mode === 'compact' && bestChars / totalChars >= SUPPRESSION_THRESHOLD,
  };
}

export function computeParagraphFontBaseline(
  runs: AnnotatedRun[],
  options?: { formattingMode?: FormattingMode },
): FontBaseline {
  const mode = options?.formattingMode ?? 'compact';
  const color = computeModal(runs, (r) => r.formatting.colorHex, mode);
  const fontSize = computeModal(runs, (r) => r.formatting.fontSizePt, mode);
  const fontName = computeModal(runs, (r) => r.formatting.fontName, mode);

  return {
    // Automatic colour is never emitted, so it is "no modal colour" here.
    modalColor: color.modal === 'auto' ? null : color.modal,
    colorSuppressed: color.suppressed,
    modalFontSizePt: fontSize.modal ?? 0,
    fontSizeSuppressed: fontSize.suppressed,
    modalFontName: fontName.modal ?? '',
    fontNameSuppressed: fontName.suppressed,
  };
}

// ── Tag emission ─────────────────────────────────────────────────────

type ActiveTags = {
  hyperlinkUrl: string | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  // The source w:highlight value (e.g. "green"), or null when unhighlighted. Compact mode
  // emits the value-less <highlight> regardless; full mode carries it as a color attribute.
  highlightVal: string | null;
  // Only ever true when the caller opted into small caps (annotation bodies).
  smallCaps: boolean;
  color: string | null;
  fontSize: number | null; // points (display units)
  fontName: string | null;
};

function tagsEqual(a: ActiveTags, b: ActiveTags): boolean {
  return (
    a.hyperlinkUrl === b.hyperlinkUrl &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.highlightVal === b.highlightVal &&
    a.smallCaps === b.smallCaps &&
    a.color === b.color &&
    a.fontSize === b.fontSize &&
    a.fontName === b.fontName
  );
}

function fontTagString(tags: ActiveTags): string | null {
  const attrs: string[] = [];
  if (tags.color !== null) attrs.push(`color="${escapeHtmlAttribute(tags.color)}"`);
  if (tags.fontSize !== null) attrs.push(`size="${tags.fontSize}"`);
  if (tags.fontName !== null) attrs.push(`face="${escapeHtmlAttribute(tags.fontName)}"`);
  return attrs.length > 0 ? `<font ${attrs.join(' ')}>` : null;
}

function hasFontAttrs(tags: ActiveTags): boolean {
  return tags.color !== null || tags.fontSize !== null || tags.fontName !== null;
}

function closeTags(out: string[], tags: ActiveTags): void {
  if (tags.highlightVal !== null) out.push(`</${HIGHLIGHT_TAG}>`);
  if (tags.smallCaps) out.push(`</${SMALL_CAPS_TAG}>`);
  if (tags.underline) out.push('</u>');
  if (tags.italic) out.push('</i>');
  if (tags.bold) out.push('</b>');
  if (hasFontAttrs(tags)) out.push('</font>');
  if (tags.hyperlinkUrl !== null) out.push('</a>');
}

/**
 * Escape a string for safe inclusion inside an HTML double-quoted attribute value. Exported so
 * the HTML serializer (`serialize_html.ts`) reuses one attribute-escaper rather than re-deriving
 * it and drifting from what the tag emitter assumes.
 */
export function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function openTags(out: string[], tags: ActiveTags, mode: FormattingMode): void {
  if (tags.hyperlinkUrl !== null) {
    out.push(`<a href="${escapeHtmlAttribute(tags.hyperlinkUrl)}">`);
  }
  const ft = fontTagString(tags);
  if (ft) out.push(ft);
  if (tags.bold) out.push('<b>');
  if (tags.italic) out.push('<i>');
  if (tags.underline) out.push('<u>');
  if (tags.smallCaps) out.push(`<${SMALL_CAPS_TAG}>`);
  if (tags.highlightVal !== null) {
    // Only full mode carries the source w:highlight value; compact mode stays byte-identical
    // to the historical value-less form (mergeAdjacentTags collapses adjacent pairs there).
    out.push(
      mode === 'full'
        ? `<${HIGHLIGHT_TAG} color="${escapeHtmlAttribute(tags.highlightVal)}">`
        : `<${HIGHLIGHT_TAG}>`,
    );
  }
}

function desiredTagsForRun(
  run: AnnotatedRun,
  baseline: FormattingBaseline,
  fontBaseline: FontBaseline | null,
  includeSmallCaps: boolean,
): ActiveTags {
  if (run.isHeaderRun) {
    return {
      hyperlinkUrl: null,
      bold: false, italic: false, underline: false, highlightVal: null, smallCaps: false,
      color: null, fontSize: null, fontName: null,
    };
  }

  const highlightVal = typeof run.formatting.highlightVal === 'string'
    ? run.formatting.highlightVal
    : null;

  // BIU
  let bold: boolean;
  let italic: boolean;
  let underline: boolean;
  if (!baseline.suppressed) {
    bold = run.formatting.bold === true;
    italic = run.formatting.italic === true;
    underline = run.formatting.underline === true;
  } else {
    bold = run.formatting.bold !== null && run.formatting.bold !== baseline.bold
      ? run.formatting.bold
      : false;
    italic = run.formatting.italic !== null && run.formatting.italic !== baseline.italic
      ? run.formatting.italic
      : false;
    underline = run.formatting.underline !== null && run.formatting.underline !== baseline.underline
      ? run.formatting.underline
      : false;
  }

  // Font properties (paragraph-local baseline)
  let color: string | null = null;
  let fontSize: number | null = null;
  let fontName: string | null = null;

  if (fontBaseline) {
    // Color: emit only when suppressed and differs from modal, or not suppressed and has a value
    if (fontBaseline.colorSuppressed) {
      if (run.formatting.colorHex !== null &&
          run.formatting.colorHex !== 'auto' &&
          run.formatting.colorHex !== fontBaseline.modalColor) {
        color = run.formatting.colorHex;
      }
    } else if (run.formatting.colorHex && run.formatting.colorHex !== 'auto') {
      color = run.formatting.colorHex;
    }

    // Font size: emit only when suppressed and differs from modal, or not suppressed and > 0
    if (fontBaseline.fontSizeSuppressed) {
      // An unresolved size differs from any modal but has no value to emit.
      if (run.formatting.fontSizePt !== fontBaseline.modalFontSizePt) {
        fontSize = run.formatting.fontSizePt;
      }
    } else if (run.formatting.fontSizePt !== null && run.formatting.fontSizePt > 0) {
      fontSize = run.formatting.fontSizePt;
    }

    // Font name: emit only when suppressed and differs from modal, or not suppressed and has a value
    if (fontBaseline.fontNameSuppressed) {
      if (run.formatting.fontName !== fontBaseline.modalFontName) {
        fontName = run.formatting.fontName || null;
      }
    } else if (run.formatting.fontName) {
      fontName = run.formatting.fontName;
    }
  }

  return {
    hyperlinkUrl: run.hyperlinkUrl,
    bold, italic, underline, highlightVal,
    // Absolute, like full-mode b/i/u: an unresolved value is not small caps.
    smallCaps: includeSmallCaps && run.formatting.smallCaps === true,
    color, fontSize, fontName,
  };
}

/**
 * Wrap each run's text in the inline formatting tags it deviates by.
 *
 * `includeSmallCaps` adds a `<smallcaps>` tag around runs whose effective `w:smallCaps` is on.
 * Only annotation bodies (comments, footnotes) ask for it, because docx-markdoc reads their
 * `tagged_text` back as annotation runs and must not lose small caps. The body document view
 * leaves it off, so `read_file` output for body text is unchanged by it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.33
 * @see https://github.com/UseJunior/safe-docx/issues/1622
 */
export function emitFormattingTags(params: {
  runs: AnnotatedRun[];
  baseline: FormattingBaseline;
  fontBaseline?: FontBaseline | null;
  formattingMode?: FormattingMode;
  includeSmallCaps?: boolean;
}): string {
  const { runs, baseline, fontBaseline } = params;
  const mode = params.formattingMode ?? 'compact';
  const includeSmallCaps = params.includeSmallCaps ?? false;
  if (runs.length === 0) return '';

  const out: string[] = [];
  let active: ActiveTags = {
    hyperlinkUrl: null,
    bold: false, italic: false, underline: false, highlightVal: null, smallCaps: false,
    color: null, fontSize: null, fontName: null,
  };

  for (const run of runs) {
    if (!run.text) continue;
    const desired = desiredTagsForRun(run, baseline, fontBaseline ?? null, includeSmallCaps);
    if (!tagsEqual(active, desired)) {
      closeTags(out, active);
      openTags(out, desired, mode);
      active = desired;
    }
    out.push(run.text);
  }

  closeTags(out, active);
  return out.join('');
}

// ── Adjacent tag merging ─────────────────────────────────────────────

// Build a pattern matching </font><font ...> with identical attributes.
const FONT_ADJACENT_RE = /<\/font>(<font [^>]*>)/g;

export function mergeAdjacentTags(tagged: string): string {
  let result = tagged;
  let prev: string;
  do {
    prev = result;
    result = result
      .replace(/<\/b><b>/g, '')
      .replace(/<\/i><i>/g, '')
      .replace(/<\/u><u>/g, '')
      .replace(new RegExp(`</${SMALL_CAPS_TAG}><${SMALL_CAPS_TAG}>`, 'g'), '')
      .replace(new RegExp(`</${HIGHLIGHT_TAG}><${HIGHLIGHT_TAG}>`, 'g'), '');

    // Collapse identical adjacent font tags: </font><font color="X" size="Y"> → remove if same
    FONT_ADJACENT_RE.lastIndex = 0;
    result = result.replace(FONT_ADJACENT_RE, (_match, nextOpen: string, offset: number) => {
      // Find the preceding <font ...> opening tag for this </font>
      const beforeClose = result.slice(0, offset);
      const lastOpenIdx = beforeClose.lastIndexOf('<font ');
      if (lastOpenIdx === -1) return _match;
      const lastOpenEnd = beforeClose.indexOf('>', lastOpenIdx);
      if (lastOpenEnd === -1) return _match;
      const prevOpen = beforeClose.slice(lastOpenIdx, lastOpenEnd + 1);
      if (prevOpen === nextOpen) return ''; // identical — merge
      return _match;
    });
  } while (result !== prev);
  return result;
}

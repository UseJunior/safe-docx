/**
 * Shared DOM-based tag parser for inline formatting tags in replacement/insertion text.
 *
 * Supports: <b>, <i>, <u>, <highlight>, <highlighting>, <header>, <RunInHeader>, <font>
 * The <font> tag supports color, size, and face attributes.
 */

import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlDomElement, Node as XmlDomNode } from '@xmldom/xmldom';
import { stripAllInlineTags } from '@usejunior/docx-core';
import type { ReplacementPart } from '@usejunior/docx-core';

// Re-export stripAllInlineTags for convenience
export { stripAllInlineTags };

// ── Public types ────────────────────────────────────────────────────

export type ParsedSegmentState = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike?: boolean;
  highlighting: boolean;
  header: boolean;
  color: string | null;
  fontSize: number | null; // half-points (OOXML internal)
  fontName: string | null;
};

export type ParsedReplacementSegment = ParsedSegmentState & { text: string };

// ── Tag detection ───────────────────────────────────────────────────

const MARKUP_TAG_RE = /<\/?(?:b|i|u|highlight|highlighting|header|RunInHeader|font)[\s>\/]/;

export function hasAnyMarkupTags(text: string): boolean {
  return MARKUP_TAG_RE.test(text);
}

export function hasHeaderTags(text: string): boolean {
  return (
    text.includes('<header>') ||
    text.includes('</header>') ||
    text.includes('<RunInHeader>') ||
    text.includes('</RunInHeader>')
  );
}

export function hasInlineStyleTags(text: string): boolean {
  return (
    text.includes('<b>') ||
    text.includes('</b>') ||
    text.includes('<i>') ||
    text.includes('</i>') ||
    text.includes('<u>') ||
    text.includes('</u>')
  );
}

// ── Counter-based pre-validation ────────────────────────────────────

// Known tag names for counter-based balance checking.
// Maps opening tag patterns to { key, errCode, closePattern }.
type CounterKey = 'header' | 'highlighting' | 'bold' | 'italic' | 'underline' | 'strike' | 'font';

interface TagPattern {
  open: string;
  close: string;
  key: CounterKey;
  errOpen: string;
  errClose: string;
}

const TAG_PATTERNS: TagPattern[] = [
  { open: '<header>', close: '</header>', key: 'header', errOpen: 'UNBALANCED_HEADER_TAGS', errClose: 'UNBALANCED_HEADER_TAGS' },
  { open: '<RunInHeader>', close: '</RunInHeader>', key: 'header', errOpen: 'UNBALANCED_HEADER_TAGS', errClose: 'UNBALANCED_HEADER_TAGS' },
  { open: '<highlight>', close: '</highlight>', key: 'highlighting', errOpen: 'UNBALANCED_HIGHLIGHT_TAGS', errClose: 'UNBALANCED_HIGHLIGHT_TAGS' },
  { open: '<highlighting>', close: '</highlighting>', key: 'highlighting', errOpen: 'UNBALANCED_HIGHLIGHT_TAGS', errClose: 'UNBALANCED_HIGHLIGHT_TAGS' },
  { open: '<b>', close: '</b>', key: 'bold', errOpen: 'UNBALANCED_BOLD_TAGS', errClose: 'UNBALANCED_BOLD_TAGS' },
  { open: '<i>', close: '</i>', key: 'italic', errOpen: 'UNBALANCED_ITALIC_TAGS', errClose: 'UNBALANCED_ITALIC_TAGS' },
  { open: '<strike>', close: '</strike>', key: 'strike', errOpen: 'UNBALANCED_STRIKE_TAGS', errClose: 'UNBALANCED_STRIKE_TAGS' },
  { open: '<u>', close: '</u>', key: 'underline', errOpen: 'UNBALANCED_UNDERLINE_TAGS', errClose: 'UNBALANCED_UNDERLINE_TAGS' },
];

// Font tags need special handling because they have attributes: <font ...>
// We detect them separately.

function preValidateCounters(text: string, allowStrike = false): void {
  const counters: Record<CounterKey, number> = {
    header: 0,
    highlighting: 0,
    bold: 0,
    italic: 0,
    underline: 0,
    strike: 0,
    font: 0,
  };

  // Simple tag patterns (no attributes)
  for (const tp of TAG_PATTERNS) {
    if (tp.key === 'strike' && !allowStrike) continue;
    let idx = 0;
    while ((idx = text.indexOf(tp.open, idx)) !== -1) {
      counters[tp.key]++;
      idx += tp.open.length;
    }
    idx = 0;
    while ((idx = text.indexOf(tp.close, idx)) !== -1) {
      counters[tp.key]--;
      if (counters[tp.key] < 0) throw new Error(tp.errClose);
      idx += tp.close.length;
    }
  }

  // Font open tags: <font ...> (with attributes)
  const fontOpenRe = /<font\b/g;
  let m: RegExpExecArray | null;
  while ((m = fontOpenRe.exec(text)) !== null) {
    counters.font++;
  }
  // Font close tags: </font>
  let fci = 0;
  while ((fci = text.indexOf('</font>', fci)) !== -1) {
    counters.font--;
    if (counters.font < 0) throw new Error('UNBALANCED_FONT_TAGS');
    fci += 7;
  }

  // Check remaining open counts
  if (counters.header > 0) throw new Error('UNBALANCED_HEADER_TAGS');
  if (counters.highlighting > 0) throw new Error('UNBALANCED_HIGHLIGHT_TAGS');
  if (counters.bold > 0) throw new Error('UNBALANCED_BOLD_TAGS');
  if (counters.italic > 0) throw new Error('UNBALANCED_ITALIC_TAGS');
  if (counters.strike > 0) throw new Error('UNBALANCED_STRIKE_TAGS');
  if (counters.underline > 0) throw new Error('UNBALANCED_UNDERLINE_TAGS');
  if (counters.font > 0) throw new Error('UNBALANCED_FONT_TAGS');
}

// ── Quote-aware tag boundary tokenizer ──────────────────────────────

const KNOWN_TAG_NAMES = new Set([
  'b', 'i', 'u', 'highlight', 'highlighting', 'header', 'RunInHeader', 'font',
]);

/**
 * Identify known tag boundaries in the input text, handling quoted attribute
 * values that may contain `>` or `&`. Returns the XML-escaped text wrapped
 * in `<root>...</root>` ready for DOM parsing.
 */
function prepareForDomParsing(text: string, allowStrike = false): string {
  const parts: string[] = [];
  let i = 0;

  while (i < text.length) {
    if (text[i] === '<') {
      // Try to match a known tag boundary
      const tagResult = tryMatchKnownTag(text, i, allowStrike);
      if (tagResult) {
        parts.push(tagResult.tagText);
        i = tagResult.end;
        continue;
      }
      // Not a known tag — escape the `<` as `&lt;`
      parts.push('&lt;');
      i++;
    } else if (text[i] === '&') {
      parts.push('&amp;');
      i++;
    } else {
      parts.push(text[i]!);
      i++;
    }
  }

  return `<root>${parts.join('')}</root>`;
}

interface TagMatch {
  tagText: string;
  end: number;
}

interface OpenTag {
  name: string;
  raw: string;
}

function getTagName(tagText: string): string {
  const match = /^<\/?([A-Za-z]+)/.exec(tagText);
  return match![1];
}

function tryMatchKnownTag(text: string, start: number, allowStrike: boolean): TagMatch | null {
  const isClose = text[start + 1] === '/';
  const nameStart = isClose ? start + 2 : start + 1;

  // Extract tag name
  let nameEnd = nameStart;
  while (nameEnd < text.length && /[a-zA-Z]/.test(text[nameEnd]!)) {
    nameEnd++;
  }
  const tagName = text.slice(nameStart, nameEnd);
  if (!KNOWN_TAG_NAMES.has(tagName) && !(allowStrike && tagName === 'strike')) return null;

  // For close tags: expect `>`
  if (isClose) {
    if (text[nameEnd] !== '>') return null;
    return { tagText: `</${tagName}>`, end: nameEnd + 1 };
  }

  // For open tags: scan for closing `>`, respecting quoted attribute values
  let j = nameEnd;
  // Self-closing tags or tags with no attributes
  if (j < text.length && text[j] === '>') {
    return { tagText: `<${tagName}>`, end: j + 1 };
  }

  // Must have whitespace after tag name for attributes
  if (j >= text.length || text[j] !== ' ') return null;

  // Scan through attributes, handling quoted values
  const attrParts: string[] = [`<${tagName}`];
  while (j < text.length && text[j] !== '>') {
    if (text[j] === '"') {
      // Quoted attribute value — scan to closing quote
      attrParts.push('"');
      j++;
      while (j < text.length && text[j] !== '"') {
        if (text[j] === '&') {
          attrParts.push('&amp;');
        } else if (text[j] === '<') {
          attrParts.push('&lt;');
        } else {
          attrParts.push(text[j]!);
        }
        j++;
      }
      if (j < text.length) {
        attrParts.push('"');
        j++; // skip closing quote
      }
    } else if (text[j] === "'") {
      // Single-quoted attribute value
      attrParts.push("'");
      j++;
      while (j < text.length && text[j] !== "'") {
        if (text[j] === '&') {
          attrParts.push('&amp;');
        } else if (text[j] === '<') {
          attrParts.push('&lt;');
        } else {
          attrParts.push(text[j]!);
        }
        j++;
      }
      if (j < text.length) {
        attrParts.push("'");
        j++; // skip closing quote
      }
    } else {
      attrParts.push(text[j]!);
      j++;
    }
  }

  if (j >= text.length) return null; // no closing `>`
  attrParts.push('>');
  j++; // skip `>`

  return { tagText: attrParts.join(''), end: j };
}

function repairKnownTagNesting(text: string, allowStrike = false): string {
  const parts: string[] = [];
  const stack: OpenTag[] = [];
  let i = 0;

  while (i < text.length) {
    if (text[i] !== '<') {
      parts.push(text[i]!);
      i++;
      continue;
    }

    const tagResult = tryMatchKnownTag(text, i, allowStrike);
    if (!tagResult) {
      parts.push(text[i]!);
      i++;
      continue;
    }

    const { tagText, end } = tagResult;
    const tagName = getTagName(tagText);

    if (!tagText.startsWith('</')) {
      stack.push({ name: tagName, raw: tagText });
      parts.push(tagText);
      i = end;
      continue;
    }

    const stackIndex = stack.map((tag) => tag.name).lastIndexOf(tagName);
    /* v8 ignore start -- counter pre-validation prevents orphan closes here */
    if (stackIndex === -1) {
      parts.push(tagText);
      i = end;
      continue;
    }
    /* v8 ignore stop */

    if (stackIndex === stack.length - 1) {
      stack.pop();
      parts.push(tagText);
      i = end;
      continue;
    }

    const toReopen = stack.slice(stackIndex + 1);
    for (let j = stack.length - 1; j > stackIndex; j--) {
      parts.push(`</${stack[j]!.name}>`);
    }
    parts.push(tagText);
    stack.splice(stackIndex);
    for (const tag of toReopen) {
      parts.push(tag.raw);
      stack.push(tag);
    }
    i = end;
  }

  return parts.join('');
}

// ── DOM walker ──────────────────────────────────────────────────────

const EMPTY_STATE: ParsedSegmentState = {
  bold: false,
  italic: false,
  underline: false,
  highlighting: false,
  header: false,
  color: null,
  fontSize: null,
  fontName: null,
};

function statesEqual(a: ParsedSegmentState, b: ParsedSegmentState): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.highlighting === b.highlighting &&
    a.header === b.header &&
    a.color === b.color &&
    a.fontSize === b.fontSize &&
    a.fontName === b.fontName
  );
}

function pushSegment(out: ParsedReplacementSegment[], text: string, state: ParsedSegmentState): void {
  if (!text) return;
  const prev = out[out.length - 1];
  if (prev && statesEqual(prev, state)) {
    prev.text += text;
    return;
  }
  out.push({ text, ...state });
}

const TAG_NAME_TO_STATE_KEY: Record<string, keyof ParsedSegmentState | 'font'> = {
  b: 'bold',
  i: 'italic',
  u: 'underline',
  strike: 'strike',
  highlight: 'highlighting',
  highlighting: 'highlighting',
  header: 'header',
  RunInHeader: 'header',
  font: 'font',
};

/** Decode one named-entity layer emitted by the public formatting-tag attribute escaper. */
function decodeFormattingAttribute(value: string | null): string | null {
  return value
    ?.replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&') ?? null;
}

function walkNode(
  node: XmlDomNode,
  state: ParsedSegmentState,
  out: ParsedReplacementSegment[],
): void {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3 /* TEXT_NODE */) {
      pushSegment(out, child.nodeValue as string, state);
    } else if (child.nodeType === 1 /* ELEMENT_NODE */) {
      const el = child as XmlDomElement;
      const tagName = el.nodeName;
      const stateKey = TAG_NAME_TO_STATE_KEY[tagName]!;

      if (stateKey === 'font') {
        // Attribute scanning escapes raw ampersands before XML parsing, so the
        // DOM decode only removes that parser-safety layer. Remove exactly one
        // additional emitter-owned entity layer here; getAttribute returns ""
        // for absent attrs, so use || null to normalize empty strings.
        const colorAttr = decodeFormattingAttribute(el.getAttribute('color') || null);
        const sizeAttr = decodeFormattingAttribute(el.getAttribute('size') || null);
        const faceAttr = decodeFormattingAttribute(el.getAttribute('face') || null);
        let fontSize = state.fontSize;
        if (sizeAttr !== null) {
          // Validate after conversion so finite point values cannot overflow
          // into an infinite half-point value passed to the mutation layer.
          fontSize = Number(sizeAttr) * 2;
          if (!Number.isFinite(fontSize) || fontSize <= 0) {
            throw new Error(`Invalid font size: ${sizeAttr}. Use a finite positive size in points.`);
          }
        }

        const newState: ParsedSegmentState = {
          ...state,
          color: colorAttr ?? state.color,
          fontSize, // pt → half-points
          fontName: faceAttr ?? state.fontName,
        };
        walkNode(el, newState, out);
      } else {
        // Boolean toggle — set to true
        const newState: ParsedSegmentState = { ...state, [stateKey]: true };
        walkNode(el, newState, out);
      }
    }
  }
}

// ── Main parser entry point ─────────────────────────────────────────

export function splitTaggedText(text: string, allowStrike = false): ParsedReplacementSegment[] {
  // Step 1: Counter-based pre-validation (primary error gate)
  preValidateCounters(text, allowStrike);

  // Step 2: Prepare XML-safe string for DOM parsing
  const xmlText = prepareForDomParsing(text, allowStrike);
  const parser = new DOMParser({ onError: () => {} });

  // Step 3: Parse with xmldom, retrying once with repaired tag nesting for
  // counter-balanced but cross-nested markup such as <b><i>x</b></i>.
  let doc;
  try {
    doc = parser.parseFromString(xmlText, 'text/xml');
  } catch {
    const repairedText = repairKnownTagNesting(text, allowStrike);
    doc = parser.parseFromString(prepareForDomParsing(repairedText, allowStrike), 'text/xml');
  }
  const root = doc.documentElement as XmlDomElement;

  // Step 4: Walk DOM and build segments
  const out: ParsedReplacementSegment[] = [];
  walkNode(root, { ...EMPTY_STATE }, out);

  // Step 5: Return segments (coalescing happens in pushSegment)
  return out.length > 0 ? out : [{ text: '', ...EMPTY_STATE }];
}

// ── Utility exports ─────────────────────────────────────────────────

export function segmentAddRunProps(seg: ParsedReplacementSegment): NonNullable<ReplacementPart['addRunProps']> | undefined {
  const add: NonNullable<ReplacementPart['addRunProps']> = {};
  if (seg.bold) add.bold = true;
  if (seg.italic) add.italic = true;
  if (seg.strike) add.strike = true;
  if (seg.underline) add.underline = true;
  if (seg.highlighting) add.highlight = true;
  if (seg.color) add.color = seg.color;
  if (seg.fontSize !== null) add.fontSize = seg.fontSize;
  if (seg.fontName) add.fontName = seg.fontName;
  return Object.keys(add).length > 0 ? add : undefined;
}

export const UNKNOWN_MARKUP_TAG_WARNING_CODE = 'UNKNOWN_MARKUP_TAG';

const ATTRIBUTE_LIST_RE = /^(?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))+\s*$/;

interface CandidateUnknownTag {
  name: string;
  isClose: boolean;
  selfClosing: boolean;
  hasAttribute: boolean;
  end: number;
}

function tryMatchCandidateUnknownTag(text: string, start: number): CandidateUnknownTag | null {
  const isClose = text[start + 1] === '/';
  const nameStart = isClose ? start + 2 : start + 1;
  if (nameStart >= text.length || !/[A-Za-z]/.test(text[nameStart]!)) return null;

  let nameEnd = nameStart + 1;
  while (nameEnd < text.length && /[A-Za-z0-9_:-]/.test(text[nameEnd]!)) {
    nameEnd++;
  }
  const tagName = text.slice(nameStart, nameEnd);
  if (KNOWN_TAG_NAMES.has(tagName)) return null;

  if (isClose) {
    let j = nameEnd;
    while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
    if (j >= text.length || text[j] !== '>') return null;
    return { name: tagName, isClose: true, selfClosing: false, hasAttribute: false, end: j + 1 };
  }

  let j = nameEnd;
  while (j < text.length && text[j] !== '>' && text[j] !== '\n' && text[j] !== '\r') {
    const ch = text[j]!;
    if (ch === '"' || ch === "'") {
      j++;
      while (j < text.length && text[j] !== ch && text[j] !== '\n' && text[j] !== '\r') j++;
      if (j >= text.length || text[j] !== ch) return null;
      j++;
    } else if (ch === '<') {
      return null;
    } else {
      j++;
    }
  }
  if (j >= text.length || text[j] !== '>') return null;

  const innerTail = text.slice(nameEnd, j);
  const selfClosing = innerTail.endsWith('/');
  const attrSection = selfClosing ? innerTail.slice(0, -1) : innerTail;
  if (attrSection.length === 0) {
    return { name: tagName, isClose: false, selfClosing, hasAttribute: false, end: j + 1 };
  }
  if (!/^\s/.test(attrSection)) return null;
  if (attrSection.trim().length === 0) {
    return { name: tagName, isClose: false, selfClosing, hasAttribute: false, end: j + 1 };
  }
  if (!ATTRIBUTE_LIST_RE.test(attrSection)) return null;
  return { name: tagName, isClose: false, selfClosing, hasAttribute: true, end: j + 1 };
}

export function findUnknownMarkupTags(text: string, allowStrike = false): string[] {
  const candidates: CandidateUnknownTag[] = [];
  const closedTagNames = new Set<string>();
  let i = 0;

  while (i < text.length) {
    if (text[i] !== '<') {
      i++;
      continue;
    }
    const known = tryMatchKnownTag(text, i, allowStrike);
    if (known) {
      i = known.end;
      continue;
    }
    const candidate = tryMatchCandidateUnknownTag(text, i);
    if (candidate) {
      candidates.push(candidate);
      if (candidate.isClose) closedTagNames.add(candidate.name);
      i = candidate.end;
      continue;
    }
    i++;
  }

  const seen = new Set<string>();
  const unknownTags: string[] = [];
  for (const candidate of candidates) {
    if (candidate.isClose || candidate.selfClosing || candidate.hasAttribute || closedTagNames.has(candidate.name)) {
      if (!seen.has(candidate.name)) {
        seen.add(candidate.name);
        unknownTags.push(candidate.name);
      }
    }
  }
  return unknownTags;
}

export function formatUnknownMarkupTagWarning(tag: string): string {
  return (
    `${UNKNOWN_MARKUP_TAG_WARNING_CODE}: Unknown inline tag <${tag}> was written as literal text. ` +
    `Supported tags: b, i, u, highlight, header, RunInHeader, font.`
  );
}

export function collectUnknownMarkupTagWarnings(text: string, allowStrike = false): string[] {
  return findUnknownMarkupTags(text, allowStrike).map(formatUnknownMarkupTagWarning);
}

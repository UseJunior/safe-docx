import { expandSignatureBlocks } from './signature-block.js';
/**
 * The `emphasisFormats` check (#1801): where the style profile changes how
 * `**…**` and `*…*` format their text, each character of the body and the
 * footnotes that sits in strong, emphasis or a formatting tag must show what
 * that markup sets: the keys strong and emphasis name, in the profile's
 * formats, with `strongEmphasis`'s keys over both where they cover the same
 * text (`***…***`), and bold, italic and underline for `{% b %}`, `{% i %}`
 * and `{% u %}`, the inner markup winning a key both name. A note to draft's
 * lead-in must show its `noteLeadInStyle`.
 *
 * What a character shows is read as Word reads it: its run's direct
 * formatting, else its character style's, else its paragraph style's
 * (through `w:basedOn`), else the document defaults. So a heading style's
 * underline that strong's `"underline": "none"` must turn off is seen.
 *
 * The source is mapped onto the build as `pull` maps it, reading through a
 * note-to-draft anchor and a run-in heading (#1782); each footnote's
 * paragraphs are mapped onto the notes in the order the body refers to them.
 * Only the keys the markup sets are compared, so a table header's bold or a
 * heading's own formatting is not this check's. A paragraph whose markup
 * does not map is counted, and counted again as unverified when its source
 * holds emphasis markup.
 */
import Markdoc, { type Node as MarkdocNode } from '@markdoc/markdoc';
import JSZip from 'jszip';
import { parseXml } from '@usejunior/docx-core';
import { autoCrossReferenceEdits, type CreationLowering } from './lower.js';
import { noteRendering, rationaleTag, readSourceNotes } from './notes.js';
import { emphasisFormatsOf, type CreationEmphasisFormat, type CreationProfile } from './profile.js';
import { buildSourceMap, mapSourceParagraph, type AutoReferenceSpan, type SourceHolder, type SourcePiece } from './pull-source.js';
import { readPullDocx, runFormatSignature, type PullParagraph } from './pull-docx.js';
import { removeIgnorableTags } from './ignorable-tags.js';
import { resolveLiteralHeadingNumbers } from './heading-literals.js';
import { curlSourceQuotes, smartQuotesOn } from './smart-quotes.js';
import { soleInlineTag } from './validate.js';

export type EmphasisFormatsMismatch = { story: 'body' | 'footnote'; paragraph: number; text: string; expected: string; actual: string };

export type EmphasisFormatsCheck = {
  passed: boolean;
  detail?: string;
  /** Body paragraphs whose characters in emphasis markup were compared. */
  paragraphs: number;
  /** Footnote paragraphs whose characters in emphasis markup, or a lead-in, were compared. */
  footnoteParagraphs: number;
  /** Characters compared. */
  characters: number;
  /** Source paragraphs that could not be mapped onto the build (see `pull`), left out. */
  unmappedParagraphs: number;
  /** Of those, the ones whose source holds emphasis markup (`*`, `_`, `{% b %}`, `{% i %}`, `{% u %}`): not verified. */
  unverifiedParagraphs: number;
  mismatches: EmphasisFormatsMismatch[];
  /** The first compared character read with its first expected key turned over must mismatch. */
  negativeControlDetected: boolean | 'not applicable';
};

/** Bold and italic on or off; underline by its kind (`single`, `double`, …) or `none`, so a double underline is not a single one. */
type Flags = { bold?: boolean; italic?: boolean; underline?: string };
type Shown = Required<Flags>;
const KEYS = ['bold', 'italic', 'underline'] as const;
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The formats the check holds the build to: see `emphasisFormatsOf`. */
type EmphasisFormatsOf = ReturnType<typeof emphasisFormatsOf>;

/** What the markup chain from the paragraph down to `holder` sets, outermost first, so an inner holder wins. */
function expectedFormat(holder: number, holders: readonly SourceHolder[], formats: EmphasisFormatsOf): Flags {
  const byId = new Map(holders.map((entry) => [entry.id, entry]));
  const chain: SourceHolder[] = [];
  for (let at: SourceHolder | undefined = byId.get(holder); at; at = at.parent === null ? undefined : byId.get(at.parent)) chain.unshift(at);
  const out: Flags = {};
  const apply = (format: CreationEmphasisFormat) => {
    if (format.bold !== undefined) out.bold = format.bold;
    if (format.italic !== undefined) out.italic = format.italic;
    if (format.underline !== undefined) out.underline = format.underline;
  };
  for (const entry of chain) {
    if (entry.kind === 'strong' || entry.kind === 'em') {
      apply(entry.kind === 'strong' ? formats.strong : formats.emphasis);
      // `***text***`: the inner of the pair, so strongEmphasis's keys go over the combined result.
      if (entry.strongEmphasis && formats.strongEmphasis) apply(formats.strongEmphasis);
    }
    else if (entry.kind === 'b') out.bold = true;
    else if (entry.kind === 'i') out.italic = true;
    else if (entry.kind === 'u') out.underline = 'single';
  }
  return out;
}

/** What a run format signature (see `runFormatSignature`) sets: bold and italic on or off, the underline's kind (`none` for off) and the character style. */
function readFlags(signature: string): Flags & { style?: string } {
  const out: Flags & { style?: string } = {};
  for (const part of signature.split(',')) {
    if (part === 'b' || part === 'b=off') out.bold = part === 'b';
    else if (part === 'i' || part === 'i=off') out.italic = part === 'i';
    else if (part.startsWith('u=')) out.underline = part === 'u=off' ? 'none' : part.slice('u='.length);
    else if (part.startsWith('style=')) out.style = part.slice('style='.length);
  }
  return out;
}

/** The styles part's bold, italic and underline, by style id through `w:basedOn`, and the document defaults'. */
class StyleFlags {
  private readonly own = new Map<string, { flags: Flags; basedOn?: string; type: string; isDefault: boolean }>();
  private readonly defaults: Flags;

  constructor(xml: string | null) {
    const document = xml ? parseXml(xml) : undefined;
    for (const style of document ? Array.from(document.getElementsByTagNameNS(W, 'style')) : []) {
      const basedOn = Array.from(style.childNodes).find((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'basedOn');
      this.own.set(style.getAttributeNS(W, 'styleId') ?? '', {
        flags: readFlags(runFormatSignature(style)),
        ...(basedOn ? { basedOn: basedOn.getAttributeNS(W, 'val') ?? '' } : {}),
        type: style.getAttributeNS(W, 'type') ?? '',
        isDefault: ['1', 'true', 'on'].includes(style.getAttributeNS(W, 'default') ?? ''),
      });
    }
    const rPrDefault = document?.getElementsByTagNameNS(W, 'rPrDefault').item(0) ?? null;
    this.defaults = readFlags(runFormatSignature(rPrDefault));
  }

  /** What a style sets, through its basedOn chain; a paragraph without a style takes the default paragraph style. */
  chain(id: string | undefined, type: 'paragraph' | 'character'): Flags {
    let at = id ?? (type === 'paragraph' ? [...this.own.entries()].find(([, style]) => style.type === 'paragraph' && style.isDefault)?.[0] : undefined);
    const out: Flags = {};
    const visited = new Set<string>();
    while (at !== undefined && !visited.has(at)) {
      visited.add(at);
      const style = this.own.get(at);
      if (!style) break;
      out.bold ??= style.flags.bold;
      out.italic ??= style.flags.italic;
      out.underline ??= style.flags.underline;
      at = style.basedOn;
    }
    return out;
  }

  /** What a character shows: direct, then character style, then paragraph style, then the defaults. */
  shown(signature: string, paragraphStyle: string | undefined): Shown {
    const direct = readFlags(signature);
    const character = this.chain(direct.style, 'character');
    const paragraph = this.chain(paragraphStyle, 'paragraph');
    const pick = <K extends (typeof KEYS)[number]>(key: K) => direct[key] ?? character[key] ?? paragraph[key] ?? this.defaults[key];
    return { bold: pick('bold') ?? false, italic: pick('italic') ?? false, underline: pick('underline') ?? 'none' };
  }
}

const describe = (format: Flags): string => KEYS
  .filter((key) => format[key] !== undefined)
  .map((key) => (key === 'underline' ? (format.underline === 'none' ? 'not underline' : format.underline === 'single' ? 'underline' : `${format.underline} underline`) : format[key] ? key : `not ${key}`))
  .join(' ') || 'plain';

/** Whether `shown` agrees with every key `expected` sets. */
const agrees = (expected: Flags, shown: Shown): boolean => KEYS.every((key) => expected[key] === undefined || expected[key] === shown[key]);

/** Source markup that sets emphasis: a paragraph holding it that does not map goes unverified. */
const EMPHASIS_MARKUP = /[*_]|\{%\s*\/?(?:b|i|u)\s*%\}/u;

const SHOWN_UNDER_EMPHASIS = new Set(['fill-bracket', 'cross-reference', 'generated']);

/**
 * The run format a character is displayed with. A field's characters carry the whole field's signature (see
 * `fieldFormatSignature`): one format when its runs agree, else each run format with the length of displayed text it
 * covers (`format#length`, `&`-joined). Here the character takes the format of the run that displays it.
 */
function displayedFormat(read: PullParagraph, at: number): string {
  const signature = read.formats[at] ?? '';
  if (!signature.includes('#')) return signature;
  const field = read.crossReferences.find((reference) => at >= reference.offset && at < reference.offset + reference.text.length);
  if (!field) return signature;
  let left = at - field.offset;
  for (const segment of signature.split('&')) {
    const hash = segment.lastIndexOf('#');
    const length = segment.slice(hash + 1).split('/').reduce((sum, part) => sum + (/^\d+$/u.test(part) ? Number(part) : 0), 0);
    if (left < length) return segment.slice(0, hash);
    left -= length;
  }
  return signature;
}

type Tally = {
  characters: number;
  mismatches: EmphasisFormatsMismatch[];
  control?: { expected: Flags; shown: Shown };
};

/**
 * Compare one mapped paragraph: each non-space character of a text piece under markup that sets a key, read at
 * `offset` past the piece's place in `read` (a note's lead-in comes first). Returns whether any was compared.
 */
function compareParagraph(
  pieces: readonly SourcePiece[], holders: readonly SourceHolder[], read: PullParagraph, offset: number, styles: StyleFlags,
  formats: EmphasisFormatsOf, where: Pick<EmphasisFormatsMismatch, 'story' | 'paragraph'>, tally: Tally,
  expectedOf: (piece: SourcePiece) => Flags = (piece) => expectedFormat(piece.holder, holders, formats),
): boolean {
  let compared = false;
  let first: EmphasisFormatsMismatch | undefined;
  for (const piece of pieces) {
    // Source text, and the text markup shows in its place under the same emphasis: a fill-in's brackets, a
    // cross-reference's number and the "Section " before it. A signature line, a run-in heading's join and an
    // e-signature marker are not emphasis text.
    if (piece.end <= piece.start || !(piece.kind === 'text' || (piece.kind === 'fixed' && SHOWN_UNDER_EMPHASIS.has(piece.what ?? '')))) continue;
    const expected = expectedOf(piece);
    if (Object.keys(expected).length === 0) continue;
    for (let at = piece.start + offset; at < piece.end + offset; at += 1) {
      // White space shows no formatting: Word and the build may set it either way at a run's edge.
      if (/\s/u.test(read.text[at] ?? '')) continue;
      const shown = styles.shown(displayedFormat(read, at), read.style);
      compared = true;
      tally.characters += 1;
      tally.control ??= { expected, shown };
      if (!agrees(expected, shown) && !first) {
        first = { ...where, text: piece.text.trim().slice(0, 60), expected: describe(expected), actual: describe(Object.fromEntries(Object.keys(expected).map((key) => [key, shown[key as keyof Shown]]))) };
      }
    }
  }
  if (first) tally.mismatches.push(first);
  return compared;
}

/** The paragraph nodes of each footnote the build holds, in the order the body refers to them, and whether a lead-in opens it. */
function sourceFootnotes(ast: MarkdocNode, lowering: CreationLowering): Array<{ paragraphs: MarkdocNode[] | undefined; leadIn: boolean }> {
  const settings = lowering.notes.settings;
  const notes = readSourceNotes(ast);
  const definitions = new Map<string, MarkdocNode>();
  // A block tag, or one written on one line, which parses as a paragraph holding only it.
  const tagOf = (node: MarkdocNode): MarkdocNode | undefined => (node.type === 'tag' ? node : soleInlineTag(node));
  for (const child of ast.children) {
    const tag = tagOf(child);
    if (tag?.tag === 'footnote' && typeof tag.attributes.id === 'string') definitions.set(tag.attributes.id, tag);
  }
  // A tag's paragraphs, or the tag itself when its content is written on its line (one paragraph).
  const paragraphsOf = (tag: MarkdocNode | undefined): MarkdocNode[] | undefined => {
    if (!tag || tag.children.length === 0) return undefined;
    if (tag.children.every((child) => child.type === 'paragraph')) return tag.children;
    return tag.children.some((child) => child.type === 'paragraph') ? undefined : [tag];
  };
  const out: Array<{ paragraphs: MarkdocNode[] | undefined; leadIn: boolean }> = [];
  const walk = (node: MarkdocNode): void => {
    if (node.type === 'tag' && (node.tag === 'footnote' || node.tag === 'rationale')) return;
    if (node.type === 'tag' && node.tag === 'fnref') {
      out.push({ paragraphs: paragraphsOf(definitions.get(String(node.attributes.id))), leadIn: false });
      return;
    }
    node.children.forEach(walk);
    // Footnote mode puts an anchor's note marks after its text (see `applyCreationNotes`).
    const anchor = node.type === 'tag' && node.tag === 'ntd' ? notes.anchors.find((candidate) => candidate.node === node) : undefined;
    for (const rationale of anchor?.rationales ?? []) {
      if (noteRendering(rationale, settings) !== 'footnote') continue;
      // Its paragraphs with text, as the footnote renders them (see `rationaleParagraphs`).
      const tag = rationaleTag(rationale.node);
      const paragraphs = paragraphsOf(tag)?.filter((paragraph) => paragraph === tag || /\S/u.test(Markdoc.format(paragraph)));
      out.push({ paragraphs: paragraphs && paragraphs.length === rationale.inlines.length ? paragraphs : undefined, leadIn: settings.leadIn !== '' });
    }
  };
  walk(ast);
  return out;
}

/**
 * Run the check on a build of `source` under `profile` (present only when the
 * profile sets `emphasisFormats`). `lowering` is the build's lowering, for the
 * block each paragraph came from and the notes settings.
 */
export async function emphasisFormatsCheck(source: string, profile: CreationProfile, profileInput: unknown, lowering: CreationLowering, docx: Buffer): Promise<EmphasisFormatsCheck> {
  const formats = emphasisFormatsOf(profile);
  const smartQuotes = smartQuotesOn(profile);
  // The source as pull reads it: LF line endings, ignorable tags and literal heading numbers removed as create removes them.
  const text = resolveLiteralHeadingNumbers(expandSignatureBlocks(removeIgnorableTags(source.replace(/\r\n?/gu, '\n')).source, profileInput).source);
  const autoReferences: AutoReferenceSpan[] = autoCrossReferenceEdits(text, profileInput);
  const built = await readPullDocx(docx);
  const styles = new StyleFlags(await (await JSZip.loadAsync(docx)).file('word/styles.xml')?.async('string') ?? null);
  const options = { transparentTags: new Set(['ntd']), runIn: true };
  const tally: Tally = { characters: 0, mismatches: [] };
  let paragraphs = 0;
  let footnoteParagraphs = 0;
  let unmappedParagraphs = 0;
  let unverifiedParagraphs = 0;
  const unmapped = (markup: string) => {
    unmappedParagraphs += 1;
    if (EMPHASIS_MARKUP.test(markup)) unverifiedParagraphs += 1;
  };

  const map = buildSourceMap(text, lowering.paragraphEntries, built.paragraphs, autoReferences, smartQuotes, options);
  for (const paragraph of map.paragraphs) {
    if (!paragraph.pieces || !paragraph.holders) {
      if (paragraph.kind !== 'generated') unmapped(map.source.slice(map.lineStarts[paragraph.line - 1] ?? 0, map.lineStarts[paragraph.endLine] ?? map.source.length));
      continue;
    }
    if (compareParagraph(paragraph.pieces, paragraph.holders, built.paragraphs[paragraph.index]!, 0, styles, formats, { story: 'body', paragraph: paragraph.index + 1 }, tally)) paragraphs += 1;
  }

  // The footnotes: the source's, in the order the body refers to them, onto the build's.
  const ast = Markdoc.parse(text);
  if (smartQuotes) curlSourceQuotes(ast);
  const notes = sourceFootnotes(ast, lowering);
  const leadIn = lowering.notes.settings.leadIn;
  const leadInStyle = lowering.notes.settings.leadInStyle;
  const leadInBold = leadInStyle === 'bold' || leadInStyle === 'bold-italic';
  const leadInItalic = leadInStyle === 'italic' || leadInStyle === 'bold-italic';
  notes.forEach((note, index) => {
    const read = notes.length === built.noteParagraphs.length ? built.noteParagraphs[index]! : undefined;
    const markupOf = (paragraph: MarkdocNode) => Markdoc.format(paragraph);
    if (!note.paragraphs || !read || read.length !== note.paragraphs.length) {
      // A note's lead-in is the profile's, not the source's: a note that does not align leaves it unverified too.
      (note.paragraphs ?? [undefined]).forEach((paragraph, at) => unmapped(note.leadIn && at === 0 ? '*' : paragraph ? markupOf(paragraph) : '*'));
      return;
    }
    note.paragraphs.forEach((node, at) => {
      const paragraph = read[at]!;
      // A note's number and the space after it are the note's own; its text starts at the first character the source holds.
      let offset = paragraph.text.length - paragraph.text.trimStart().length;
      let compared = false;
      if (note.leadIn && at === 0) {
        if (!paragraph.text.startsWith(`${leadIn} `, offset)) {
          // The note shows another lead-in, or none: a mismatch, whatever its formatting.
          tally.mismatches.push({ story: 'footnote', paragraph: index + 1, text: leadIn, expected: `the lead-in "${leadIn}"`, actual: `"${paragraph.text.trimStart().slice(0, leadIn.length + 1)}"` });
          return;
        }
        // The lead-in shows its own style, bold and italic each on or off, whatever strong and emphasis set.
        const piece: SourcePiece = { kind: 'text', text: leadIn, start: 0, end: leadIn.length, holder: 0 };
        compared = compareParagraph([piece], [], paragraph, offset, styles, formats, { story: 'footnote', paragraph: index + 1 }, tally, () => ({ bold: leadInBold, italic: leadInItalic }));
        offset += leadIn.length + 1;
      }
      const mapped = mapSourceParagraph(text, node, { text: paragraph.text.slice(offset), crossReferences: paragraph.crossReferences }, autoReferences, smartQuotes, options);
      if ('problem' in mapped) {
        unmapped(markupOf(node));
        return;
      }
      compared = compareParagraph(mapped.pieces, mapped.holders, paragraph, offset, styles, formats, { story: 'footnote', paragraph: index + 1 }, tally) || compared;
      if (compared) footnoteParagraphs += 1;
    });
  });

  // The negative control: the first compared character, read with its first expected key turned over, must mismatch.
  let negativeControlDetected: boolean | 'not applicable' = 'not applicable';
  const control = tally.control;
  if (control) {
    const key = KEYS.find((name) => control.expected[name] !== undefined)!;
    const turned = key === 'underline' ? (control.shown.underline === 'none' ? 'single' : 'none') : !control.shown[key];
    negativeControlDetected = !agrees(control.expected, { ...control.shown, [key]: turned });
  }
  const { mismatches, characters } = tally;
  const passed = mismatches.length === 0 && negativeControlDetected !== false;
  const first = mismatches[0];
  return {
    passed,
    paragraphs,
    footnoteParagraphs,
    characters,
    unmappedParagraphs,
    unverifiedParagraphs,
    mismatches,
    negativeControlDetected,
    ...(passed ? {} : { detail: first ? `${first.story === 'footnote' ? 'footnote' : 'paragraph'} ${first.paragraph}: "${first.text}" should be ${first.expected}, read ${first.actual}` : 'the negative control was not detected' }),
  };
}

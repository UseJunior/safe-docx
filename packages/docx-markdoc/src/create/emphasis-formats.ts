/**
 * The `emphasisFormats` check (#1801): where the style profile changes how
 * `**…**` and `*…*` format their text, each character of the body that sits
 * in strong, emphasis or a formatting tag must carry, as direct run
 * formatting, what that markup sets: the keys strong and emphasis name, in
 * the profile's formats, and bold, italic and underline for `{% b %}`,
 * `{% i %}` and `{% u %}`, the inner markup winning a key both name.
 *
 * The source is mapped onto the build's paragraphs as `pull` maps it: a
 * paragraph whose markup does not map (see {@link buildSourceMap}) is counted
 * and left out, and only the keys the markup sets are compared, so a table
 * header's bold or a heading's own formatting is not this check's.
 */
import { autoCrossReferenceEdits, type CreationLowering } from './lower.js';
import { emphasisFormatsOf, type CreationEmphasisFormat, type CreationProfile } from './profile.js';
import { buildSourceMap, type SourceHolder } from './pull-source.js';
import { readPullDocx } from './pull-docx.js';
import { removeIgnorableTags } from './ignorable-tags.js';
import { resolveLiteralHeadingNumbers } from './heading-literals.js';
import { smartQuotesOn } from './smart-quotes.js';

export type EmphasisFormatsMismatch = { paragraph: number; text: string; expected: string; actual: string };

export type EmphasisFormatsCheck = {
  passed: boolean;
  detail?: string;
  /** Body paragraphs whose characters in emphasis markup were compared. */
  paragraphs: number;
  /** Characters compared. */
  characters: number;
  /** Source paragraphs that could not be mapped onto the build (see `pull`), left out. */
  unmappedParagraphs: number;
  mismatches: EmphasisFormatsMismatch[];
  /** The first compared character read with its first expected key turned over must mismatch. */
  negativeControlDetected: boolean | 'not applicable';
};

type Expected = { bold?: boolean; italic?: boolean; underline?: boolean };

/** What the markup chain from the paragraph down to `holder` sets, outermost first, so an inner holder wins. */
function expectedFormat(holder: number, holders: readonly SourceHolder[], formats: { strong: CreationEmphasisFormat; emphasis: CreationEmphasisFormat }): Expected {
  const byId = new Map(holders.map((entry) => [entry.id, entry]));
  const chain: SourceHolder[] = [];
  for (let at: SourceHolder | undefined = byId.get(holder); at; at = at.parent === null ? undefined : byId.get(at.parent)) chain.unshift(at);
  const out: Expected = {};
  const apply = (format: CreationEmphasisFormat) => {
    if (format.bold !== undefined) out.bold = format.bold;
    if (format.italic !== undefined) out.italic = format.italic;
    if (format.underline !== undefined) out.underline = format.underline === 'single';
  };
  for (const entry of chain) {
    if (entry.kind === 'strong') apply(formats.strong);
    else if (entry.kind === 'em') apply(formats.emphasis);
    else if (entry.kind === 'b') out.bold = true;
    else if (entry.kind === 'i') out.italic = true;
    else if (entry.kind === 'u') out.underline = true;
  }
  return out;
}

/** The bold, italic and underline a run format signature (see `runFormatSignature`) sets directly. */
function readFormat(signature: string): Required<Expected> {
  const parts = new Set(signature.split(',').filter(Boolean));
  return { bold: parts.has('b'), italic: parts.has('i'), underline: parts.has('u=single') };
}

const describe = (format: Expected): string => (['bold', 'italic', 'underline'] as const)
  .filter((key) => format[key] !== undefined).map((key) => (format[key] ? key : `not ${key}`)).join(' ') || 'plain';

/** Whether `actual` agrees with every key `expected` sets. */
const agrees = (expected: Expected, actual: Required<Expected>): boolean => (['bold', 'italic', 'underline'] as const)
  .every((key) => expected[key] === undefined || expected[key] === actual[key]);

/**
 * Run the check on a build of `source` under `profile` (present only when the
 * profile sets `emphasisFormats`). `lowering` is the build's lowering, for the
 * block each paragraph came from.
 */
export async function emphasisFormatsCheck(source: string, profile: CreationProfile, profileInput: unknown, lowering: CreationLowering, docx: Buffer): Promise<EmphasisFormatsCheck> {
  const formats = emphasisFormatsOf(profile);
  // The source as pull reads it: LF line endings, ignorable tags and literal heading numbers removed as create removes them.
  const text = resolveLiteralHeadingNumbers(removeIgnorableTags(source.replace(/\r\n?/gu, '\n')).source);
  const built = await readPullDocx(docx);
  const map = buildSourceMap(text, lowering.paragraphEntries, built.paragraphs, autoCrossReferenceEdits(text, profileInput), smartQuotesOn(profile));
  const mismatches: EmphasisFormatsMismatch[] = [];
  let paragraphs = 0;
  let characters = 0;
  let unmappedParagraphs = 0;
  let control: { expected: Expected; actual: Required<Expected> } | undefined;
  for (const paragraph of map.paragraphs) {
    if (!paragraph.pieces || !paragraph.holders) {
      if (paragraph.kind !== 'generated') unmappedParagraphs += 1;
      continue;
    }
    const read = built.paragraphs[paragraph.index]!;
    let compared = false;
    let first: EmphasisFormatsMismatch | undefined;
    for (const piece of paragraph.pieces) {
      if (piece.kind !== 'text' || piece.end <= piece.start) continue;
      const expected = expectedFormat(piece.holder, paragraph.holders, formats);
      if (Object.keys(expected).length === 0) continue;
      for (let at = piece.start; at < piece.end; at += 1) {
        // White space shows no formatting: Word and the build may set it either way at a run's edge.
        if (/\s/u.test(read.text[at] ?? '')) continue;
        const actual = readFormat(read.formats[at] ?? '');
        compared = true;
        characters += 1;
        control ??= { expected, actual };
        if (!agrees(expected, actual) && !first) {
          first = { paragraph: paragraph.index + 1, text: piece.text.trim().slice(0, 60), expected: describe(expected), actual: describe(Object.fromEntries(Object.keys(expected).map((key) => [key, actual[key as keyof Expected]]))) };
        }
      }
    }
    if (compared) paragraphs += 1;
    if (first) mismatches.push(first);
  }
  // The negative control: the first compared character, read with its first expected key turned over, must mismatch.
  let negativeControlDetected: boolean | 'not applicable' = 'not applicable';
  if (control) {
    const key = (['bold', 'italic', 'underline'] as const).find((name) => control!.expected[name] !== undefined)!;
    negativeControlDetected = !agrees(control.expected, { ...control.actual, [key]: !control.actual[key] });
  }
  const passed = mismatches.length === 0 && negativeControlDetected !== false;
  return {
    passed,
    paragraphs,
    characters,
    unmappedParagraphs,
    mismatches,
    negativeControlDetected,
    ...(passed ? {} : { detail: mismatches.length > 0 ? `paragraph ${mismatches[0]!.paragraph}: "${mismatches[0]!.text}" should be ${mismatches[0]!.expected}, read ${mismatches[0]!.actual}` : 'the negative control was not detected' }),
  };
}

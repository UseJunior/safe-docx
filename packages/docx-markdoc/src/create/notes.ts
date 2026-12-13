import Markdoc, { type Node as MarkdocNode } from '@markdoc/markdoc';
import { RATIONALE_ATTRIBUTES } from '../markdoc.js';
import { CreationErrorCollector } from './creation-errors.js';
import { NOTES_MODES, checkParseErrors, creationError, lineOf, parseCreationFrontmatter, type CreationFrontmatter, type NotesMode } from './validate.js';

/**
 * Notes to draft in created documents (#1708).
 *
 * An inline `{% ntd id="…" %}…{% /ntd %}` marks an anchor span of body text,
 * and top-level `{% rationale for="<id>" visibility="internal|external-facing" %}`
 * blocks attach notes to it. The notes mode decides what reaches the DOCX:
 *
 * - `comments` (the default): each selected note becomes a Word comment whose
 *   range is exactly the anchor. External-facing notes are selected; internal
 *   ones only with `dangerouslyIncludeInternalComments`, as in compile.
 * - `footnotes`: each external-facing note becomes a footnote at the end of the
 *   anchor, its text led by the profile's lead-in ("Note to Draft:"). Internal
 *   notes are always dropped.
 * - `none`: every note is dropped.
 *
 * In every mode the anchor text stays in the body as ordinary text, spaces
 * included. Whitespace at the start or end of an anchor is not part of what
 * the note covers (#1756): a comment's range and a footnote's reference sit on
 * the anchor text without it, and the whitespace stays beside them. An anchor
 * may sit inside another (#1755), at any depth and on the same boundaries:
 * comment ranges then overlap, and each footnote follows its own anchor. An
 * anchor may hold a cross-reference (`{% xref /%}`, #1776), which stays a live
 * REF field inside it: a comment range spans the whole field and a footnote
 * reference follows it. Attributes
 * of a rationale other than `for` and `visibility` are metadata: kept in the
 * source, never rendered.
 *
 * The notes are resolved on the Markdoc syntax tree before creation
 * validation, so the rest of the grammar never sees a rationale: footnote mode
 * rewrites anchors into `{% fnref /%}` marks and notes into `{% footnote %}`
 * blocks, the other modes unwrap anchors whose notes are all dropped, and
 * every rationale block leaves the tree.
 */

export { NOTES_MODES, type NotesMode };
export const DEFAULT_NOTES_MODE: NotesMode = 'comments';

/** The lead-in styles a footnote note may take. */
export const NOTE_LEAD_IN_STYLES = ['bold', 'italic', 'bold-italic', 'plain'] as const;
export type NoteLeadInStyle = (typeof NOTE_LEAD_IN_STYLES)[number];

/** How a caller asks for notes: the mode (else the frontmatter's `notes:`, else comments) and the internal opt-in. */
export type CreationNotesOptions = {
  mode?: NotesMode;
  /** Comments mode only: also render internal notes. Never settable from the source. */
  dangerouslyIncludeInternalComments?: boolean;
};

/** The resolved notes settings, with the footnote lead-in from the style profile. */
export type CreationNotesSettings = {
  mode: NotesMode;
  includeInternal: boolean;
  leadIn: string;
  leadInStyle: NoteLeadInStyle;
};

export type NoteVisibility = 'internal' | 'external-facing';

export type SourceRationale = {
  for: string;
  visibility: NoteVisibility;
  /** The note's paragraphs as plain text (a soft break reads as one space). */
  paragraphs: string[];
  /** The note's paragraphs as Markdoc inline nodes, for a footnote body. */
  inlines: MarkdocNode[][];
  /** Attributes other than `for` and `visibility`: kept, never rendered. */
  metadata: Record<string, string>;
  line?: number;
  /** The node in the syntax tree's top level. */
  node: MarkdocNode;
};

export type SourceAnchor = {
  id: string;
  /**
   * The anchor span's plain text, as the body shows it, except that a
   * cross-reference it holds (#1776) reads as nothing: its number depends on
   * the document. {@link anchorShownText} fills it in.
   */
  text: string;
  line?: number;
  node: MarkdocNode;
  /** The cross-reference target id (`{% #id %}`) of the heading or list item holding it, if any. */
  target?: string;
  /** Its notes, in source order. */
  rationales: SourceRationale[];
};

/** Every anchor (document order) and rationale (source order) of a creation source. */
export type SourceNotes = { anchors: SourceAnchor[]; rationales: SourceRationale[] };

/** A rationale's `for` and `visibility` are its own; any other attribute is metadata. */
const RATIONALE_KEYS = Object.keys(RATIONALE_ATTRIBUTES);

/** Inline nodes an anchor may hold: text, soft breaks and cross-references, under bold, italic, underline and small caps. */
const ANCHOR_FORMATTING_TAGS = new Set(['u', 'smallcaps', 'b', 'i']);

/** Whether a node is, or holds, a cross-reference, which shows its target's number or text (#1776). */
function holdsCrossReference(node: MarkdocNode): boolean {
  return (node.type === 'tag' && node.tag === 'xref') || node.children.some(holdsCrossReference);
}

/**
 * The text an anchor shows: its plain text with each cross-reference it holds
 * (#1776), in document order, read as `shown` gives it, and where in that text
 * each reference's shown text starts. A number reference with format="section"
 * shows "Section " before the number, and a bare number with a label (#1780)
 * its label and one space, as create writes them; the number starts after it.
 * A suffix (#1824) follows the number.
 */
export function anchorShownText(anchor: MarkdocNode, shown: readonly string[]): { text: string; offsets: number[] } {
  let text = '';
  const offsets: number[] = [];
  const visit = (node: MarkdocNode): void => {
    if (node.type === 'tag' && node.tag === 'xref') {
      if (node.attributes.show !== 'text' && node.attributes.format === 'section') text += 'Section ';
      else if (node.attributes.number === 'bare' && typeof node.attributes.label === 'string') text += `${node.attributes.label} `;
      offsets.push(text.length);
      text += shown[offsets.length - 1] ?? '';
      // A number reference's suffix (#1824) follows its field.
      if (node.attributes.show !== 'text' && typeof node.attributes.suffix === 'string') text += node.attributes.suffix;
      return;
    }
    if (node.type === 'text') text += String(node.attributes.content ?? '');
    else if (node.type === 'softbreak') text += ' ';
    else node.children.forEach(visit);
  };
  anchor.children.forEach(visit);
  return { text, offsets };
}

/** How many cross-references an anchor holds, nested anchors included. */
export function anchorCrossReferences(anchor: MarkdocNode): number {
  const count = (node: MarkdocNode): number => (node.type === 'tag' && node.tag === 'xref' ? 1 : 0) + node.children.reduce((sum, child) => sum + count(child), 0);
  return anchor.children.reduce((sum, child) => sum + count(child), 0);
}

/** Tags whose content cannot hold an anchor: the anchor must sit in plain body text. */
const NO_ANCHOR_INSIDE = new Set(['footnote', 'fill', 'literal', 'tc', 'xref', 'fnref', 'esign-anchor', 'rationale', 'signer']);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

/** The rationale tag a top-level node stands for: the block itself, or a paragraph whose only content is one. */
export function rationaleTag(node: MarkdocNode): MarkdocNode | undefined {
  if (node.type === 'tag' && node.tag === 'rationale') return node;
  if (node.type !== 'paragraph') return undefined;
  const inline = node.children.length === 1 && node.children[0]!.type === 'inline' ? node.children[0]! : undefined;
  const meaningful = inline?.children.filter((child) => !(child.type === 'text' && !String(child.attributes.content ?? '').trim())) ?? [];
  return meaningful.length === 1 && meaningful[0]!.type === 'tag' && meaningful[0]!.tag === 'rationale' ? meaningful[0] : undefined;
}

/** Plain text of anchor or note content; any other node is refused by `allowed`. */
function plainText(node: MarkdocNode): string {
  if (node.type === 'text') return String(node.attributes.content ?? '');
  if (node.type === 'softbreak') return ' ';
  return node.children.map(plainText).join('');
}

/** Edit distance, for telling a typo of `for` or `visibility` from a metadata attribute. */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const kept = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = kept;
    }
  }
  return row[b.length]!;
}

/**
 * The required attribute an extra attribute name is a misspelling of, if any:
 * the same name after folding case, `-` and `_`; the same letters in another
 * order (`fro`, `visiblity`); or, for a name of four letters or more, a small
 * edit distance (`visibilty`).
 */
function misspelt(name: string, known: readonly string[]): string | undefined {
  const fold = (value: string) => value.toLowerCase().replace(/[-_]/gu, '');
  const letters = (value: string) => [...fold(value)].sort().join('');
  return known.find((candidate) => fold(candidate) === fold(name)
    || letters(candidate) === letters(name)
    || (candidate.length >= 4 && distance(fold(candidate), fold(name)) <= Math.min(2, Math.floor(candidate.length / 4))));
}

/**
 * Check an anchor's content: text, soft breaks and cross-references under
 * bold, italic, underline or small caps, and some text (a cross-reference
 * counts, as it shows its target's number or text). A nested `{% ntd %}`
 * (#1755) is checked as an anchor of its own when the walk reaches it; an
 * `{% xref /%}` (#1776) is checked by creation validation like any other.
 */
function checkAnchorContent(anchor: MarkdocNode): void {
  const visit = (node: MarkdocNode): void => {
    if (node.type === 'text' || node.type === 'softbreak') return;
    if (node.type === 'tag' && (node.tag === 'ntd' || node.tag === 'xref')) return;
    if (node.type === 'strong' || node.type === 'em' || (node.type === 'tag' && ANCHOR_FORMATTING_TAGS.has(node.tag ?? ''))) {
      node.children.forEach(visit);
      return;
    }
    creationError(
      'INVALID_NTD',
      `{% ntd %} may hold only text, bold, italic, underline, small caps and cross-references ({% xref %}), not ${node.type === 'tag' ? `{% ${node.tag} %}` : `'${node.type}'`}.`,
      anchor,
    );
  };
  anchor.children.forEach(visit);
  if (!plainText(anchor).trim() && !holdsCrossReference(anchor)) creationError('INVALID_NTD', '{% ntd %} needs anchor text, such as {% ntd id="term" %}within 30 days{% /ntd %}.', anchor);
}

/** A rationale's content: paragraphs of text, soft breaks, bold and italic. */
function rationaleParagraphs(tag: MarkdocNode): MarkdocNode[][] {
  const paragraphs = tag.children.some((child) => child.type === 'paragraph')
    ? tag.children.map((child) => {
      if (child.type !== 'paragraph') creationError('INVALID_RATIONALE', `A {% rationale %} may contain only paragraphs of text, not '${child.type === 'tag' ? `{% ${child.tag} %}` : child.type}'.`, child);
      return child.children.flatMap((inline) => (inline.type === 'inline' ? inline.children : [inline]));
    })
    : [tag.children];
  const visit = (node: MarkdocNode): void => {
    if (node.type === 'text' || node.type === 'softbreak') return;
    if (node.type === 'strong' || node.type === 'em') {
      node.children.forEach(visit);
      return;
    }
    creationError('INVALID_RATIONALE', `A {% rationale %} may hold only text, bold and italic, not ${node.type === 'tag' ? `{% ${node.tag} %}` : `'${node.type}'`}.`, tag);
  };
  paragraphs.forEach((inlines) => inlines.forEach(visit));
  if (paragraphs.every((inlines) => !inlines.map(plainText).join('').trim())) {
    creationError('INVALID_RATIONALE', '{% rationale %} needs text, such as Confirm the delivery period.', tag);
  }
  return paragraphs.filter((inlines) => inlines.map(plainText).join('').trim());
}

/**
 * Read and check a source's notes to draft without changing the tree. Fails
 * closed on an anchor without an id, a duplicate id, an anchor outside plain
 * body text (an anchor inside another anchor is allowed, #1755), a rationale away from the top level, a
 * rationale whose `for` names no anchor, an anchor no rationale attaches to,
 * and a missing, misspelt or wrongly cased `for` or `visibility` (validated
 * against compile's rationale schema). Every independent error is reported,
 * together (#1829); a pairing check that would only repeat an error already
 * reported does not run.
 */
export function readSourceNotes(ast: MarkdocNode): SourceNotes {
  const errors = new CreationErrorCollector();
  const { anchors, rationales } = readSourceNotesInto(ast, errors);
  errors.throwIfFailed();
  return { anchors, rationales };
}

/**
 * {@link readSourceNotes}, recording each error in `errors` and returning the anchors and rationales that read
 * and paired, so the placement checks of the notes still run on them (#1829).
 */
function readSourceNotesInto(ast: MarkdocNode, errors: CreationErrorCollector): SourceNotes & { duplicates: SourceAnchor[] } {
  // Parser diagnostics first, on the untouched tree: Markdoc keeps the last of
  // duplicate attributes (visibility="internal" visibility="external-facing"
  // would read as external-facing) and an unclosed tag swallows what follows.
  ast.children.forEach(checkParseErrors);
  // Each anchor, rationale and pairing is checked on its own, and every error is reported (#1829).
  const anchors: SourceAnchor[] = [];
  const rationales: SourceRationale[] = [];
  // The id= of each anchor that failed, and the anchor each failed rationale names: a pairing check on them would
  // only repeat an error already reported. A rationale that names no anchor (no for=, not even misspelt)
  // suppresses nothing.
  const failedAnchorIds = new Set<unknown>();
  const failedRationaleTargets = new Set<unknown>();
  const topLevelRationales = new Set<MarkdocNode>();
  for (const node of ast.children) {
    const tag = rationaleTag(node);
    if (tag) topLevelRationales.add(tag);
  }
  // Every well-formed anchor id seen so far, whether or not its anchor passed: a duplicate is reported even when
  // the first anchor with that id failed for another reason.
  const seenIds = new Set<string>();
  // Second uses of an id that passed: not paired (the first is), but their placement is checked with its notes.
  const duplicates: SourceAnchor[] = [];
  const readAnchor = (node: MarkdocNode, blocked: string | null, target: string | null, into: SourceAnchor[] = anchors): void => {
    if (blocked) creationError('INVALID_NTD', `{% ntd %} cannot appear inside {% ${blocked} %}.`, node);
    const id = node.attributes.id;
    if (typeof id !== 'string' || !ID_RE.test(id)) creationError('INVALID_NTD', '{% ntd %} requires id="…": letters, digits, ".", "_" or "-", such as id="delivery-term".', node);
    for (const key of Object.keys(node.attributes)) {
      if (key !== 'id') creationError('INVALID_NTD', `{% ntd %} admits only id=; put metadata such as ${key}= on its {% rationale %}.`, node);
    }
    checkAnchorContent(node);
    into.push({ id, text: plainText(node), ...(lineOf(node) === undefined ? {} : { line: lineOf(node)! }), node, ...(target === null ? {} : { target }), rationales: [] });
  };
  const visit = (node: MarkdocNode, blocked: string | null, target: string | null = null): void => {
    if (node.type === 'tag' && node.tag === 'rationale') {
      if (!topLevelRationales.has(node) && !errors.check(() => creationError('INVALID_RATIONALE', '{% rationale %} must stand at the top level, as a block of its own.', node))) {
        failedRationaleTargets.add(namedAnchor(node));
      }
      return;
    }
    if (node.type === 'tag' && node.tag === 'ntd') {
      // A second use of a well-formed id is reported on its own. While no anchor with that id has passed (the
      // first failed for another reason), this one is still read, so its own pairing and placement are checked.
      const written = node.attributes.id;
      const wellFormed = typeof written === 'string' && ID_RE.test(written);
      if (wellFormed && seenIds.has(written)) {
        errors.check(() => creationError('DUPLICATE_NTD_ID', `{% ntd id="${written}" %} is used more than once; each anchor needs its own id.`, node));
      }
      if (wellFormed) seenIds.add(written);
      if (wellFormed && anchors.some((anchor) => anchor.id === written)) errors.check(() => readAnchor(node, blocked, target, duplicates));
      else if (!errors.check(() => readAnchor(node, blocked, target)) && ['string', 'number', 'boolean'].includes(typeof written)) {
        // Only an id the pairing can match (a string, or an unquoted number or boolean read as text) is recorded.
        failedAnchorIds.add(String(written));
      }
      node.children.forEach((child) => visit(child, blocked, target));
      return;
    }
    const nowBlocked = node.type === 'tag' && NO_ANCHOR_INSIDE.has(node.tag ?? '') ? node.tag! : blocked;
    // Each heading and list item is its own bookmark target (or none): a nested item does not inherit its parent's.
    const nowTarget = node.type === 'heading' || node.type === 'item' ? (typeof node.attributes.id === 'string' ? node.attributes.id : null) : target;
    node.children.forEach((child) => visit(child, nowBlocked, nowTarget));
  };
  ast.children.forEach((node) => visit(node, null));

  const readRationale = (node: MarkdocNode, tag: MarkdocNode): void => {
    const extras = Object.keys(tag.attributes).filter((key) => !RATIONALE_KEYS.includes(key));
    for (const key of extras) {
      const meant = misspelt(key, RATIONALE_KEYS);
      if (meant) creationError('INVALID_RATIONALE', `{% rationale %} attribute '${key}' looks like a misspelling of '${meant}'; write ${meant}= exactly.`, tag);
      if (typeof tag.attributes[key] !== 'string') creationError('INVALID_RATIONALE', `{% rationale %} metadata ${key}= must be a quoted string.`, tag);
    }
    // Compile's rationale schema, plus each metadata attribute as a string.
    const schemaErrors = Markdoc.validate(
      new Markdoc.Ast.Node('tag', tag.attributes, [], 'rationale'),
      { tags: { rationale: { attributes: { ...RATIONALE_ATTRIBUTES, ...Object.fromEntries(extras.map((key) => [key, { type: String }])) } } } },
    ).filter((entry) => entry.error.level === 'error' || entry.error.level === 'critical');
    if (schemaErrors.length > 0) creationError('INVALID_RATIONALE', `{% rationale %}: ${schemaErrors.map((entry) => entry.error.message).join('; ')}.`, tag);
    const inlines = rationaleParagraphs(tag);
    rationales.push({
      for: String(tag.attributes.for),
      visibility: tag.attributes.visibility as NoteVisibility,
      paragraphs: inlines.map((paragraph) => paragraph.map(plainText).join('').trim()),
      inlines,
      metadata: Object.fromEntries(extras.map((key) => [key, String(tag.attributes[key])])),
      ...(lineOf(tag) === undefined ? {} : { line: lineOf(tag)! }),
      node,
    });
  };
  for (const node of ast.children) {
    const tag = rationaleTag(node);
    if (tag && !errors.check(() => readRationale(node, tag))) failedRationaleTargets.add(namedAnchor(tag));
  }
  for (const rationale of rationales) {
    const anchor = anchors.find((candidate) => candidate.id === rationale.for);
    if (anchor) anchor.rationales.push(rationale);
    else if (!failedAnchorIds.has(rationale.for)) {
      errors.check(() => creationError('ORPHAN_RATIONALE', `{% rationale for="${rationale.for}" %} names no {% ntd id="${rationale.for}" %} anchor.`, undefined, rationale.line));
    }
  }
  for (const anchor of anchors) {
    if (anchor.rationales.length > 0 || failedRationaleTargets.has(anchor.id)) continue;
    errors.check(() => creationError('NTD_WITHOUT_RATIONALE', `{% ntd id="${anchor.id}" %} has no {% rationale for="${anchor.id}" %}; add a note or remove the anchor.`, anchor.node));
  }
  for (const duplicate of duplicates) duplicate.rationales = anchors.find((anchor) => anchor.id === duplicate.id)?.rationales ?? [];
  return { anchors, rationales, duplicates };
}

/** The anchor id a rationale names: its for=, or the value of an attribute misspelling for; a number or boolean as text. */
function namedAnchor(tag: MarkdocNode): string | undefined {
  const misspeltFor = Object.keys(tag.attributes).find((key) => key !== 'for' && misspelt(key, ['for']) === 'for');
  const written = 'for' in tag.attributes ? tag.attributes.for : misspeltFor === undefined ? undefined : tag.attributes[misspeltFor];
  if (typeof written === 'string') return written;
  // An unquoted for=123 (or fro=123) names the anchor "123": its other error is the one problem.
  return typeof written === 'number' || typeof written === 'boolean' ? String(written) : undefined;
}

/** True when a source uses notes to draft at all. */
export function sourceHasNotes(ast: MarkdocNode): boolean {
  const visit = (node: MarkdocNode): boolean => (node.type === 'tag' && (node.tag === 'ntd' || node.tag === 'rationale')) || node.children.some(visit);
  return visit(ast);
}

/**
 * The notes settings for a build: the mode the caller asks for, else the
 * frontmatter's `notes:`, else comments; the internal opt-in, which only
 * comments mode takes; and the lead-in from the resolved style profile.
 */
export function resolveNotesSettings(
  frontmatterMode: NotesMode | undefined,
  options: CreationNotesOptions,
  profile: { noteLeadIn: string; noteLeadInStyle: NoteLeadInStyle },
): CreationNotesSettings {
  const mode = options.mode ?? frontmatterMode ?? DEFAULT_NOTES_MODE;
  if (!(NOTES_MODES as readonly string[]).includes(mode)) creationError('INVALID_NOTES_MODE', `notes must be ${NOTES_MODES.join(', ')}, got '${String(mode)}'.`);
  const includeInternal = options.dangerouslyIncludeInternalComments === true;
  if (includeInternal && mode !== 'comments') {
    creationError('INVALID_NOTES_MODE', `--dangerously-include-internal-comments renders internal notes as comments, so it needs notes mode comments, not ${mode}.`);
  }
  return { mode, includeInternal, leadIn: profile.noteLeadIn, leadInStyle: profile.noteLeadInStyle };
}

/** Whether a note reaches the DOCX under these settings, and as what. */
export function noteRendering(rationale: Pick<SourceRationale, 'visibility'>, settings: Pick<CreationNotesSettings, 'mode' | 'includeInternal'>): 'comment' | 'footnote' | null {
  if (settings.mode === 'none') return null;
  if (settings.mode === 'footnotes') return rationale.visibility === 'external-facing' ? 'footnote' : null;
  return rationale.visibility === 'external-facing' || settings.includeInternal ? 'comment' : null;
}

/** The footnote id footnote mode gives the `index`-th note of an anchor. */
export function noteFootnoteId(anchor: string, index: number): string {
  return `ntd:${anchor}:${index + 1}`;
}

/** What {@link applyCreationNotes} did: the notes read, and per anchor id the comment texts comments mode places. */
export type AppliedNotes = SourceNotes & { settings: CreationNotesSettings; comments: Map<string, string[]> };

function node(type: string, attributes: Record<string, unknown>, children: MarkdocNode[], lines: number[], tag?: string): MarkdocNode {
  const made = new Markdoc.Ast.Node(type as never, attributes, children, tag);
  made.lines = [...lines];
  return made;
}

/**
 * The lead-in as inline nodes: "Note to Draft:" bold, italic, both or plain. It is written with `{% b %}` and
 * `{% i %}`, which always set bold and italic, so the profile's `emphasisFormats` (#1801) do not change it.
 */
function leadInNodes(settings: CreationNotesSettings, lines: number[]): MarkdocNode[] {
  if (!settings.leadIn) return [];
  const text = node('text', { content: settings.leadIn }, [], lines);
  const styled = settings.leadInStyle === 'bold' ? node('tag', {}, [text], lines, 'b')
    : settings.leadInStyle === 'italic' ? node('tag', {}, [text], lines, 'i')
    : settings.leadInStyle === 'bold-italic' ? node('tag', {}, [node('tag', {}, [text], lines, 'i')], lines, 'b')
    : text;
  return [styled, node('text', { content: ' ' }, [], lines)];
}

/**
 * Read the notes, then rewrite the tree for the notes mode (see the module
 * comment). Rationale blocks leave the top level, except that in footnote
 * mode each external-facing one is replaced in place by its footnote block.
 * `originalIndex` gets each remaining top-level node's index before the
 * rewrite, so blocks keep pointing at the source's own top-level nodes.
 * `frontmatter`, when the caller has read it already, supplies the notes mode
 * without reading the frontmatter again.
 */
export function applyCreationNotes(
  ast: MarkdocNode,
  options: CreationNotesOptions,
  profile: { noteLeadIn: string; noteLeadInStyle: NoteLeadInStyle },
  originalIndex?: Map<MarkdocNode, number>,
  frontmatter: Pick<CreationFrontmatter, 'notes'> = parseCreationFrontmatter(ast.attributes.frontmatter as string | undefined),
  // Whether the grammar accepts a text cross-reference (#1746): one it refuses is reported there, once, and does
  // not also refuse a comment on its target. Every one counts when not given.
  acceptsTextReference: (xref: MarkdocNode) => boolean = () => true,
): AppliedNotes {
  // The settings and the notes are read on their own, and the anchors' placement checked before the tree is
  // rewritten, so every independent error is reported together (#1829).
  const errors = new CreationErrorCollector();
  const settings = errors.attempt(() => resolveNotesSettings(frontmatter.notes, options, profile));
  // The anchors and rationales that read and paired, whatever else failed, so their placement is still checked.
  const { duplicates, ...notes } = readSourceNotesInto(ast, errors);
  const comments = new Map<string, string[]>();
  const footnoteIds = new Map<SourceRationale, string>();
  if (notes.anchors.length === 0 && notes.rationales.length === 0) {
    errors.throwIfFailed();
    ast.children.forEach((child, index) => originalIndex?.set(child, index));
    return { ...notes, settings: settings!, comments };
  }
  const authorFootnoteIds = new Set<string>();
  const collect = (current: MarkdocNode): void => {
    if (current.type === 'tag' && (current.tag === 'footnote' || current.tag === 'fnref') && typeof current.attributes.id === 'string') authorFootnoteIds.add(current.attributes.id);
    current.children.forEach(collect);
  };
  collect(ast);
  // Targets of text cross-references: a REF result copies the target's text, and what Word shows for a comment
  // range inside it is not measured, so a comment anchor there is refused (footnote references are measured).
  const textTargets = new Set<string>();
  const collectTargets = (current: MarkdocNode): void => {
    if (current.type === 'tag' && current.tag === 'xref' && current.attributes.show === 'text' && acceptsTextReference(current)) textTargets.add(String(current.attributes.to));
    current.children.forEach(collectTargets);
  };
  collectTargets(ast);
  for (const anchor of settings ? [...notes.anchors, ...duplicates] : []) {
    const rendered = anchor.rationales.filter((rationale) => noteRendering(rationale, settings!) !== null);
    if (settings!.mode === 'comments' && rendered.length > 0 && anchor.target !== undefined && textTargets.has(anchor.target)) {
      errors.check(() => creationError(
        'INVALID_NTD',
        `{% ntd id="${anchor.id}" %} sits in "${anchor.target}", which a text cross-reference ({% xref show="text" %}) shows; a comment cannot anchor there. Move the anchor, or use footnotes or none.`,
        anchor.node,
      ));
    }
    // A duplicate's note ids are its first anchor's, already checked there.
    if (settings!.mode === 'footnotes' && !duplicates.includes(anchor)) {
      rendered.forEach((_, index) => {
        const id = noteFootnoteId(anchor.id, index);
        if (authorFootnoteIds.has(id)) errors.check(() => creationError('DUPLICATE_FOOTNOTE_ID', `Footnote id="${id}" is reserved for the notes of {% ntd id="${anchor.id}" %}; rename the footnote.`, anchor.node));
      });
    }
  }
  errors.throwIfFailed();
  if (!settings) throw new Error('unreachable: the notes settings failed with no error recorded');
  // Comment texts in document order, whatever order the anchors are rewritten in.
  for (const anchor of notes.anchors) {
    const rendered = anchor.rationales.filter((rationale) => noteRendering(rationale, settings) === 'comment');
    if (rendered.length > 0) comments.set(anchor.id, rendered.map((rationale) => rationale.paragraphs.join(' ')));
  }
  // Innermost anchors first (#1755): a nested anchor is trimmed or unwrapped before the anchor holding it, so the
  // whitespace it moves out of itself is still inside the outer anchor and the outer trim moves it out in turn.
  for (const anchor of [...notes.anchors].reverse()) {
    const rendered = anchor.rationales.filter((rationale) => noteRendering(rationale, settings) !== null);
    if (settings.mode === 'comments' && rendered.length > 0) {
      // The comment covers the anchor text without its edge whitespace, which stays in the body beside it (#1756).
      const { leading, trailing } = trimAnchorEdges(anchor.node);
      if (leading.length > 0 || trailing.length > 0) replaceInParent(ast, anchor.node, [...leading, anchor.node, ...trailing]);
      continue;
    }
    // Footnote mode puts one reference mark per note right after the anchor text, before any whitespace that ends
    // the anchor (#1756); otherwise the text stands alone.
    const marks = settings.mode === 'footnotes'
      ? rendered.map((rationale, index) => {
        const id = noteFootnoteId(anchor.id, index);
        footnoteIds.set(rationale, id);
        return node('tag', { id }, [], anchor.node.lines, 'fnref');
      })
      : [];
    if (marks.length === 0) {
      replaceInParent(ast, anchor.node, [...anchor.node.children]);
      continue;
    }
    const { leading, trailing } = trimAnchorEdges(anchor.node);
    replaceInParent(ast, anchor.node, [...leading, ...anchor.node.children, ...marks, ...trailing]);
  }
  const children: MarkdocNode[] = [];
  ast.children.forEach((child, index) => {
    const rationale = notes.rationales.find((candidate) => candidate.node === child);
    if (!rationale) {
      children.push(child);
      originalIndex?.set(child, index);
      return;
    }
    const id = footnoteIds.get(rationale);
    if (id === undefined) return;
    const lines = child.lines;
    const paragraphs = rationale.inlines.map((inlines, paragraph) => node('paragraph', {}, [
      node('inline', {}, [...(paragraph === 0 ? leadInNodes(settings, lines) : []), ...inlines], lines),
    ], lines));
    const footnote = node('tag', { id }, paragraphs, lines, 'footnote');
    children.push(footnote);
    originalIndex?.set(footnote, index);
  });
  ast.children = children;
  return { ...notes, settings, comments };
}

/**
 * Set every note to draft aside, in place, leaving the body as `none` mode
 * would: each anchor's text stays where it stands and every rationale leaves
 * the tree. Used only to go on checking the rest of a source after its notes
 * failed to resolve, so the grammar is checked on the body text alone (#1746).
 * The tree is never rendered. An anchor without text (itself a notes error)
 * leaves the word "anchor" in its place, so the block it stood in is not
 * reported again as empty.
 */
export function stripCreationNotes(ast: MarkdocNode): void {
  ast.children = ast.children.filter((child) => !rationaleTag(child));
  const strip = (current: MarkdocNode): void => {
    current.children = current.children.flatMap((child) => {
      if (child.type === 'tag' && child.tag === 'rationale') return [];
      strip(child);
      if (child.type !== 'tag' || child.tag !== 'ntd') return [child];
      // An anchor whose text is an xref keeps it, so the xref is still checked.
      return plainText(child).trim() || holdsCrossReference(child) ? child.children : [node('text', { content: 'anchor' }, [], child.lines)];
    });
  };
  strip(ast);
}

/** Replace `target` among its parent's children with `replacement`. */
function replaceInParent(root: MarkdocNode, target: MarkdocNode, replacement: MarkdocNode[]): void {
  const visit = (current: MarkdocNode): boolean => {
    const index = current.children.indexOf(target);
    if (index !== -1) {
      current.children.splice(index, 1, ...replacement);
      return true;
    }
    return current.children.some(visit);
  };
  if (!visit(root)) throw new Error('a {% ntd %} anchor was not found in its tree');
}

/** Formatting an anchor may hold, which an edge's whitespace is split out of with the formatting it has. */
function isFormattingWrapper(current: MarkdocNode): boolean {
  return current.type === 'strong' || current.type === 'em' || (current.type === 'tag' && ANCHOR_FORMATTING_TAGS.has(current.tag ?? ''));
}

/**
 * Whether an inline node shows only whitespace (a soft break shows as a space), as `String.prototype.trim` reads it.
 * A cross-reference (#1776) is never blank, nor is formatting around one: it shows its target's number or text.
 */
function isBlank(current: MarkdocNode): boolean {
  return (current.type === 'text' || current.type === 'softbreak' || isFormattingWrapper(current)) && !plainText(current).trim() && !holdsCrossReference(current);
}

/**
 * Move the whitespace at the start of `children` out of them, in place, and
 * return it as nodes of its own: blank text, soft breaks and blank formatting
 * whole; a text node's leading spaces split from its text; and, inside the
 * first formatting node, its own leading whitespace under a copy of that
 * formatting. The node holding the rest keeps its identity. `end` reads from
 * the end instead, returning the trailing whitespace in document order.
 */
function takeEdgeWhitespace(children: MarkdocNode[], end: 'start' | 'end'): MarkdocNode[] {
  const taken: MarkdocNode[] = [];
  const keep = (nodes: MarkdocNode[]) => (end === 'start' ? taken.push(...nodes) : taken.unshift(...nodes));
  while (children.length > 0) {
    const edge = end === 'start' ? 0 : children.length - 1;
    const current = children[edge]!;
    if (isBlank(current)) {
      children.splice(edge, 1);
      keep([current]);
      continue;
    }
    if (current.type === 'text') {
      const content = String(current.attributes.content ?? '');
      const space = (end === 'start' ? /^\s+/u : /\s+$/u).exec(content)?.[0] ?? '';
      if (space) {
        current.attributes.content = end === 'start' ? content.slice(space.length) : content.slice(0, content.length - space.length);
        keep([node('text', { ...current.attributes, content: space }, [], current.lines)]);
      }
    } else if (isFormattingWrapper(current)) {
      const inner = takeEdgeWhitespace(current.children, end);
      if (inner.length > 0) keep([node(current.type, { ...current.attributes }, inner, current.lines, current.tag)]);
    }
    break;
  }
  return taken;
}

/**
 * Trim an anchor to its text without edge whitespace (#1756), in place: the
 * anchor node keeps its identity and its trimmed content, and the whitespace
 * that led and ended it is returned to stand in the body beside it, so the
 * body text is unchanged while a comment range or footnote reference sits on
 * the trimmed text. Each anchor is trimmed on its own.
 */
function trimAnchorEdges(anchor: MarkdocNode): { leading: MarkdocNode[]; trailing: MarkdocNode[] } {
  const leading = takeEdgeWhitespace(anchor.children, 'start');
  const trailing = takeEdgeWhitespace(anchor.children, 'end');
  return { leading, trailing };
}

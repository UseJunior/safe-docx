import Markdoc, { type Config, type Node } from '@markdoc/markdoc';
import { DocxMarkdocError } from './errors.js';
import { crossReferenceFromAttributes } from './xref.js';
import { IR_VERSION, type AnnotationAnchor, type AnnotationParagraph, type AnnotationRunStyle, type AtomicChangeSet, type CrossReferenceSpan, type CanonicalAnnotation, type CompilationProfile, type DraftAssertion, type DraftRequirement, type MarkdocEditIR, type Rationale, type ReadOnlyStoryParagraph, type RequirementWaiver, type RetainedFormat, type RetainedFormatSpan, type RunFormat, type RunFormatSpan, type SourceParagraph, type StoryDeclaration, type ValidationIssue, type ValidationResult } from './types.js';

const stringRequired = { type: String, required: true } as const;
/** Attribute type for the removed `operation=`/`operations=` spellings. Declaring them with
 * this type makes Markdoc.validate, and so the exported markdocConfig, report the targeted
 * REMOVED_EDIT_ATTRIBUTE migration error instead of a generic invalid-attribute error.
 */
class RemovedEditAttribute {
  validate(_value: unknown, _config: Config, name: string) {
    const current = name === 'operations' ? 'edits' : 'edit';
    return [{ id: 'REMOVED_EDIT_ATTRIBUTE', level: 'error' as const, message: `${name}= was renamed to ${current}=; rename the attribute.` }];
  }
}
/** `edit=` names an edit (e.g. `add-cure-period`); rationale `for=`, annotation `edit=`,
 * requirement `satisfied-by=` and change-set `edits=` point at that name. The removed
 * `operation=` spelling stays declared with RemovedEditAttribute so it is rejected with a
 * migration message. Presence of the edit name is enforced in parseMarkdoc.
 */
const editNameAttributes = {
  edit: { type: String },
  operation: { type: RemovedEditAttribute },
};
const runFormatAttributes = {
  underline: { type: String, matches: ['single'] },
  highlight: { type: String, matches: ['yellow'] },
};

/**
 * The attributes of `{% rationale %}`: `for=` names what the note is about and
 * `visibility=` is required and exact-case. Compile validates them through
 * {@link markdocConfig}; creation validates its notes to draft against the
 * same schema.
 */
export const RATIONALE_ATTRIBUTES = {
  for: stringRequired,
  visibility: { type: String, required: true, matches: ['internal', 'external-facing'] },
};

export const markdocConfig: Config = {
  tags: {
    source: {
      selfClosing: true,
      attributes: {
        sha256: stringRequired,
        paragraphs: { type: Number, required: true },
      },
    },
    readonly: {
      attributes: {
        story: stringRequired,
        ordinal: { type: Number, required: true },
        fingerprint: stringRequired,
        reason: stringRequired,
      },
    },
    story: {
      selfClosing: true,
      attributes: {
        id: stringRequired,
        kind: { type: String, required: true, matches: ['header', 'footer'] },
        bindings: stringRequired,
        fingerprint: stringRequired,
        paragraphs: { type: Number, required: true },
        readonly: { type: Number },
      },
    },
    compilation: {
      selfClosing: true,
      attributes: {
        'revision-author': { type: String },
        'comment-author': { type: String },
        'comment-initials': { type: String },
        'build-date': { type: String },
        'external-comments': { type: String, matches: ['include', 'omit'] },
        'external-notes': { type: String, matches: ['preserve', 'comment', 'footnote', 'omit'] },
        'internal-notes': { type: String, matches: ['preserve', 'comment', 'footnote', 'omit'] },
        'unspecified-notes': { type: String, matches: ['preserve', 'comment', 'footnote', 'omit'] },
      },
    },
    para: {
      attributes: {
        story: { type: String },
        id: stringRequired,
        fingerprint: stringRequired,
        style: stringRequired,
      },
    },
    ins: { inline: true },
    del: { inline: true },
    // A REF field to a bookmarked paragraph; its content is the field's cached result (#1260).
    xref: {
      inline: true,
      attributes: {
        to: { type: String },
        bookmark: { type: String },
        show: { type: String, matches: ['number', 'text'] },
        number: { type: String, matches: ['full', 'paragraph', 'relative'] },
        hyperlink: { type: Boolean },
      },
    },
    'run-format': {
      inline: true,
      attributes: runFormatAttributes,
    },
    'retain-format': {
      inline: true,
      attributes: {
        underline: { type: String, matches: ['single', 'none'] },
        highlight: { type: String, matches: ['yellow', 'none'] },
      },
    },
    change: {
      attributes: {
        story: { type: String },
        id: stringRequired,
        fingerprint: stringRequired,
        style: stringRequired,
        ...editNameAttributes,
        format: { type: String, required: true, matches: ['inherit-source-paragraph'] },
        'format-source': { type: String },
        ...runFormatAttributes,
      },
    },
    before: {},
    after: {},
    'replace-source': {
      attributes: {
        story: { type: String },
        id: stringRequired,
        fingerprint: stringRequired,
        style: stringRequired,
        ...editNameAttributes,
        format: { type: String, required: true, matches: ['inherit-source-paragraph'] },
        'format-source': { type: String },
        ...runFormatAttributes,
      },
    },
    'delete-source': {
      selfClosing: true,
      attributes: {
        story: { type: String },
        id: stringRequired,
        fingerprint: stringRequired,
        style: stringRequired,
        ...editNameAttributes,
        format: { type: String, required: true, matches: ['inherit-source-paragraph'] },
        ...runFormatAttributes,
      },
    },
    'insert-before': {
      attributes: {
        story: { type: String },
        anchor: stringRequired,
        ...editNameAttributes,
        'style-source': { type: String },
        'format-source': { type: String },
        ...runFormatAttributes,
      },
    },
    'insert-after': {
      attributes: {
        story: { type: String },
        anchor: stringRequired,
        ...editNameAttributes,
        'style-source': { type: String },
        'format-source': { type: String },
        ...runFormatAttributes,
      },
    },
    'insert-table-rows': {
      attributes: {
        anchor: stringRequired,
        ...editNameAttributes,
        position: { type: String, required: true, matches: ['before', 'after'] },
      },
    },
    'insert-table-column': {
      attributes: {
        anchor: stringRequired,
        ...editNameAttributes,
        'width-twips': { type: Number, required: true },
        'column-index': { type: Number },
        landscape: { type: Boolean },
      },
    },
    'column-cell': { attributes: { text: { type: String } } },
    row: {},
    cell: {
      selfClosing: true,
      attributes: { text: stringRequired },
    },
    'delete-table-row': {
      selfClosing: true,
      attributes: { anchor: stringRequired, ...editNameAttributes },
    },
    rationale: {
      attributes: RATIONALE_ATTRIBUTES,
    },
    annotation: {
      attributes: {
        id: stringRequired,
        ...editNameAttributes,
        audience: { type: String, required: true, matches: ['internal', 'external-facing', 'unspecified'] },
        role: { type: String, required: true, matches: ['drafting-note', 'substantive-footnote', 'unspecified'] },
        'source-presentation': { type: String, required: true, matches: ['comment', 'footnote', 'authored'] },
        presentation: { type: String, matches: ['preserve', 'comment', 'footnote', 'omit'] },
        author: { type: String }, initials: { type: String }, date: { type: String }, 'reply-parent': { type: String },
        'source-kind': { type: String, required: true, matches: ['point', 'range'] },
        'source-paragraph': stringRequired, 'source-offset': { type: Number, required: true },
        'source-end-paragraph': { type: String }, 'source-end-offset': { type: Number },
        'anchor-kind': { type: String, required: true, matches: ['point', 'range'] },
        paragraph: stringRequired, offset: { type: Number, required: true },
        'end-paragraph': { type: String }, 'end-offset': { type: Number },
      },
    },
    'annotation-p': {},
    'annotation-run': {
      inline: true,
      attributes: {
        href: { type: String },
        style: { type: String },
        size: { type: Number },
        bold: { type: Boolean }, italic: { type: Boolean }, underline: { type: Boolean },
        smallcaps: { type: Boolean },
        color: { type: String }, highlight: { type: String },
      },
    },
    requirement: {
      attributes: {
        id: stringRequired,
        'satisfied-by': stringRequired,
        mode: { type: String, matches: ['all', 'any'] },
      },
    },
    waiver: {
      attributes: {
        for: stringRequired,
        authority: stringRequired,
      },
    },
    'change-set': {
      selfClosing: true,
      attributes: {
        id: stringRequired,
        edits: { type: String },
        operations: { type: RemovedEditAttribute },
        atomic: { type: Boolean, required: true },
      },
    },
    assert: {
      selfClosing: true,
      attributes: {
        id: stringRequired,
        kind: { type: String, required: true, matches: ['present', 'absent'] },
        text: stringRequired,
      },
    },
  },
};

function location(node: Node): number | undefined {
  return node.location?.start.line === undefined ? undefined : node.location.start.line + 1;
}

function issue(code: string, message: string, node?: Node): ValidationIssue {
  return { code, message, line: node ? location(node) : undefined };
}

function textProjection(node: Node, side: 'original' | 'revised', revisionDepth = 0): string {
  if (node.type === 'text') return String(node.attributes.content ?? '');
  if (node.type === 'softbreak' || node.type === 'hardbreak') return '\n';
  if (node.type === 'tag' && (node.tag === 'ins' || node.tag === 'del')) {
    if (revisionDepth > 0) throw new DocxMarkdocError('NESTED_REVISION', 'Revision tags may not be nested.');
    if ((node.tag === 'ins' && side === 'original') || (node.tag === 'del' && side === 'revised')) return '';
    return node.children.map((child) => textProjection(child, side, revisionDepth + 1)).join('');
  }
  return node.children.map((child) => textProjection(child, side, revisionDepth)).join('');
}

/**
 * The `{% xref %}` tags of an operative body, each with the range its content
 * (the field's cached result) occupies in the body's text projection. An
 * xref holds plain text only, sits outside run-format and retain-format, and
 * names one admitted reference form.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1260
 */
function crossReferenceSpans(node: Node, side: 'original' | 'revised', issues: ValidationIssue[]): CrossReferenceSpan[] {
  const spans: CrossReferenceSpan[] = [];
  let offset = 0;
  const visit = (current: Node, formatted: boolean, inReference: boolean): void => {
    if (current.type === 'text') {
      offset += String(current.attributes.content ?? '').length;
      return;
    }
    if (current.type === 'softbreak' || current.type === 'hardbreak') {
      if (inReference) issues.push(issue('INVALID_CROSS_REFERENCE', 'An xref holds its cached result on one line.', current));
      offset += 1;
      return;
    }
    if (current.type === 'tag' && (current.tag === 'ins' || current.tag === 'del')) {
      if ((current.tag === 'ins' && side === 'original') || (current.tag === 'del' && side === 'revised')) return;
    }
    if (current.type === 'tag' && current.tag === 'xref') {
      if (inReference) issues.push(issue('INVALID_CROSS_REFERENCE', 'An xref may not hold another xref.', current));
      if (formatted) issues.push(issue('INVALID_CROSS_REFERENCE', 'An xref may not sit inside run-format or retain-format; Word formats a field by its result runs.', current));
      const reference = crossReferenceFromAttributes(current.attributes);
      if (typeof reference === 'string') issues.push(issue('INVALID_CROSS_REFERENCE', reference, current));
      for (const child of current.walk()) {
        if (child.type === 'tag') issues.push(issue('INVALID_CROSS_REFERENCE', 'An xref holds plain text (its cached result) only.', child));
      }
      const start = offset;
      for (const child of current.children) visit(child, formatted, true);
      if (offset === start) issues.push(issue('INVALID_CROSS_REFERENCE', 'An xref holds its cached result as text; it may not be empty.', current));
      if (typeof reference !== 'string') spans.push({ start, end: offset, text: textProjection(current, side), reference });
      return;
    }
    const nowFormatted = formatted || (current.type === 'tag' && (current.tag === 'run-format' || current.tag === 'retain-format'));
    for (const child of current.children) visit(child, nowFormatted, inReference);
  };
  visit(node, false, false);
  return spans;
}

function hasCrossReference(node: Node): boolean {
  return [...node.walk()].some((child) => child.type === 'tag' && child.tag === 'xref');
}

function hasRevision(node: Node): boolean {
  return [...node.walk()].some((child) => child.type === 'tag' && (child.tag === 'ins' || child.tag === 'del'));
}

function hasRunFormat(node: Node): boolean {
  return [...node.walk()].some((child) => child.type === 'tag' && child.tag === 'run-format');
}

function hasRetainedFormat(node: Node): boolean {
  return [...node.walk()].some((child) => child.type === 'tag' && child.tag === 'retain-format');
}

function assertOnlyInlineRevisions(node: Node, issues: ValidationIssue[]): void {
  for (const child of node.walk()) {
    if (child === node || child.type !== 'tag') continue;
    if (child.tag !== 'ins' && child.tag !== 'del' && child.tag !== 'run-format' && child.tag !== 'retain-format' && child.tag !== 'xref') {
      issues.push(issue('UNSUPPORTED_NESTED_TAG', `Unsupported nested tag ${child.tag ?? '<unknown>'}.`, child));
    }
  }
}

/** These bodies are plain text, with only the declared run-format escape hatch.
 * Flattening arbitrary Markdown would silently lose links, formatting or blocks.
 */
const CROSS_REFERENCE_BODIES = new Set(['para', 'before', 'after', 'replace-source']);

function validateTextBodies(ast: Node, issues: ValidationIssue[]): void {
  const bodies = new Set(['para', 'readonly', 'before', 'after', 'replace-source', 'rationale', 'requirement', 'waiver']);
  const plainNodes = new Set(['paragraph', 'inline', 'text', 'softbreak', 'hardbreak']);
  const insertionBodies = new Set([...ast.walk()]
    .filter((node) => node.tag === 'insert-before' || node.tag === 'insert-after')
    .flatMap((node) => node.children.filter((child) => child.tag === 'after')));
  for (const node of ast.walk()) {
    if (node.type !== 'tag' || !node.tag) continue;
    if (bodies.has(node.tag)) {
      if (!insertionBodies.has(node) && node.children.filter((child) => child.type === 'paragraph').length > 1) {
        issues.push(issue('MULTIPLE_TEXT_BLOCKS', 'Use one text block; separate Markdown paragraphs cannot be flattened.', node));
      }
      for (const child of node.walk()) {
        if (child === node) continue;
        const allowedFormat = child.type === 'tag' && (child.tag === 'run-format' || child.tag === 'retain-format')
          && (node.tag === 'after' || node.tag === 'replace-source');
        const allowedReference = child.type === 'tag' && child.tag === 'xref' && CROSS_REFERENCE_BODIES.has(node.tag);
        if (!plainNodes.has(child.type) && !allowedFormat && !allowedReference) {
          issues.push(issue('UNSUPPORTED_TEXT_SYNTAX', 'Text bodies admit plain text and declared after-state run formatting only.', child));
        }
      }
    }
    if (holdsStateBlocks(node)) {
      if (node.children.some((child) => child.type !== 'tag')) {
        issues.push(issue('TEXT_OUTSIDE_STATE', 'Put all operative text inside before/after state blocks. Write each state on one line, as {% after %}Text.{% /after %}, or put its opening and closing tags on their own lines.', node));
      }
    }
  }
}

function directTagChildren(node: Node): Node[] {
  return node.children.filter((child) => child.type === 'tag');
}

function hasMeaningfulNonTagContent(node: Node): boolean {
  return node.children.some((child) => child.type !== 'tag' && textProjection(child, 'revised').trim().length > 0);
}

/** Plain cell paragraphs have no formatting that compilation could silently drop. */
function columnCellParagraphs(node: Node, issues: ValidationIssue[]): string[] {
  if (node.attributes.text !== undefined) {
    if (node.children.length > 0 || typeof node.attributes.text !== 'string'
      || /[\r\n\t]/u.test(String(node.attributes.text))) {
      issues.push(issue('INVALID_COLUMN_CELL', 'Use either one single-line text attribute or plain paragraph content in a column-cell.', node));
    }
    return [String(node.attributes.text)];
  }
  if (node.children.length === 0 || node.children.some(child => child.type !== 'paragraph')) {
    issues.push(issue('INVALID_COLUMN_CELL', 'A column-cell requires a text attribute or one or more plain paragraphs.', node));
  }
  const text = (current: Node): string => {
    if (current.type === 'text') return String(current.attributes.content ?? '');
    if (current.type === 'softbreak') return ' ';
    if (current.type !== 'paragraph' && current.type !== 'inline') {
      issues.push(issue('INVALID_COLUMN_CELL', 'Column-cell content admits plain paragraphs only; formatting, links, tags and line breaks are unsupported.', current));
      return '';
    }
    return current.children.map(text).join('');
  };
  return node.children.filter(child => child.type === 'paragraph').map(paragraph => {
    const value = text(paragraph);
    if (/[\r\n\t]/u.test(value)) issues.push(issue('INVALID_COLUMN_CELL', 'Column-cell paragraph text cannot contain CR, LF or tab.', paragraph));
    return value;
  });
}

function assertNoNestedTags(node: Node, issues: ValidationIssue[]): void {
  for (const child of node.walk()) {
    if (child !== node && child.type === 'tag') {
      issues.push(issue('UNSUPPORTED_NESTED_TAG', `Unsupported nested tag ${child.tag ?? '<unknown>'}.`, child));
    }
  }
}

function commaList(value: unknown): string[] {
  return String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
}

/** Reads the edit name from `edit=` (`edits=` on change-set). The removed `operation=`
 * (`operations=`) spelling is rejected by the schema (RemovedEditAttribute); its value
 * still feeds cross-reference checks so an unmigrated file reports one error per tag,
 * not a cascade of missing-name and orphan-reference errors.
 */
function editName(node: Node, issues: ValidationIssue[], required: boolean, plural = false): string | undefined {
  const current = plural ? 'edits' : 'edit';
  const removed = plural ? 'operations' : 'operation';
  const a = node.attributes;
  const value = a[current] ?? a[removed];
  if (value === undefined || String(value) === '') {
    if (required) issues.push(issue('MISSING_EDIT_NAME', `${node.tag} requires a non-empty ${current}= name.`, node));
    return value === undefined ? undefined : '';
  }
  return String(value);
}

const HIGHLIGHTS = new Set(['black', 'blue', 'cyan', 'green', 'magenta', 'red', 'yellow', 'white', 'darkBlue', 'darkCyan', 'darkGreen', 'darkMagenta', 'darkRed', 'darkYellow', 'darkGray', 'lightGray', 'none']);

function annotationAnchor(attributes: Record<string, unknown>, prefix: 'source-' | '', node: Node, issues: ValidationIssue[]): AnnotationAnchor {
  const kind = String(attributes[`${prefix}${prefix ? 'kind' : 'anchor-kind'}`] ?? 'point');
  const paragraphKey = prefix ? 'source-paragraph' : 'paragraph';
  const offsetKey = prefix ? 'source-offset' : 'offset';
  const paragraphId = String(attributes[paragraphKey] ?? '');
  const offset = Number(attributes[offsetKey]);
  if (!paragraphId || !Number.isInteger(offset) || offset < 0) issues.push(issue('INVALID_ANNOTATION_ANCHOR', 'Annotation coordinates require a paragraph ID and non-negative integer offset.', node));
  const point = { paragraphId, offset };
  if (kind !== 'range') return { kind: 'point', point };
  const endParagraphId = String(attributes[prefix ? 'source-end-paragraph' : 'end-paragraph'] ?? '');
  const endOffset = Number(attributes[prefix ? 'source-end-offset' : 'end-offset']);
  if (!endParagraphId || !Number.isInteger(endOffset) || endOffset < 0) issues.push(issue('INVALID_ANNOTATION_ANCHOR', 'Range anchors require an end paragraph ID and non-negative integer offset.', node));
  return { kind: 'range', start: point, end: { paragraphId: endParagraphId, offset: endOffset } };
}

function annotationBody(node: Node, issues: ValidationIssue[]): AnnotationParagraph[] {
  const paragraphs: AnnotationParagraph[] = [];
  for (const child of node.children) {
    if (child.type !== 'tag' || child.tag !== 'annotation-p') {
      if (child.type !== 'text' || String(child.attributes.content ?? '').trim()) issues.push(issue('UNSUPPORTED_ANNOTATION_BODY', 'Annotation bodies admit annotation-p blocks only.', child));
      continue;
    }
    const runs = [] as AnnotationParagraph['runs'];
    let fieldOrdinal = 0;
    type InheritedReference = NonNullable<AnnotationParagraph['runs'][number]['crossReference']>;
    const visit = (inline: Node, inherited?: AnnotationRunStyle, inheritedDestination?: string, inheritedReference?: InheritedReference): void => {
      if (inline.type === 'text') {
        const text = String(inline.attributes.content ?? '');
        if (text) runs.push({
          text,
          ...(inherited && Object.keys(inherited).length ? { style: inherited } : {}),
          ...(inheritedDestination ? { hyperlink: { destination: inheritedDestination } } : {}),
          ...(inheritedReference ? { crossReference: inheritedReference } : {}),
        });
        return;
      }
      if (inline.type === 'softbreak' || inline.type === 'hardbreak' || inline.type === 'paragraph' || inline.type === 'inline') {
        if (inheritedReference && inline.type !== 'inline') issues.push(issue('INVALID_CROSS_REFERENCE', 'An xref holds its cached result on one line.', inline));
        for (const nested of inline.children) visit(nested, inherited, inheritedDestination, inheritedReference);
        return;
      }
      if (inline.type === 'tag' && inline.tag === 'xref') {
        // A REF field in a note or comment body: compile writes it back as a field (#1260).
        const reference = crossReferenceFromAttributes(inline.attributes);
        if (typeof reference === 'string') issues.push(issue('INVALID_CROSS_REFERENCE', reference, inline));
        if (inheritedReference) issues.push(issue('INVALID_CROSS_REFERENCE', 'An xref may not hold another xref.', inline));
        if (inheritedDestination) issues.push(issue('INVALID_CROSS_REFERENCE', 'An xref may not sit inside a hyperlinked annotation-run.', inline));
        const before = runs.length;
        const field = typeof reference === 'string' ? undefined : { ...reference, field: fieldOrdinal++ };
        for (const nested of inline.children) visit(nested, inherited, inheritedDestination, field);
        if (runs.length === before) issues.push(issue('INVALID_CROSS_REFERENCE', 'An xref holds its cached result as text; it may not be empty.', inline));
        if (runs.slice(before).some((run) => run.hyperlink)) issues.push(issue('INVALID_CROSS_REFERENCE', 'An xref may not hold a hyperlinked annotation-run.', inline));
        return;
      }
      if (inline.type !== 'tag' || inline.tag !== 'annotation-run') {
        issues.push(issue('UNSUPPORTED_ANNOTATION_BODY', 'Annotation paragraphs admit text, annotation-run and xref tags only.', inline));
        return;
      }
      const style: AnnotationRunStyle = {
        ...(inline.attributes.style === undefined ? {} : { styleId: String(inline.attributes.style) }),
        ...(inline.attributes.size === undefined ? {} : { fontSizeHalfPoints: Number(inline.attributes.size) }),
        ...(inline.attributes.bold === true ? { bold: true } : {}),
        ...(inline.attributes.italic === true ? { italic: true } : {}),
        ...(inline.attributes.underline === true ? { underline: true } : {}),
        ...(typeof inline.attributes.smallcaps === 'boolean' ? { smallCaps: inline.attributes.smallcaps } : {}),
        ...(inline.attributes.color === undefined ? {} : { color: String(inline.attributes.color).toUpperCase() }),
        ...(inline.attributes.highlight === undefined ? {} : { highlight: String(inline.attributes.highlight) as AnnotationRunStyle['highlight'] }),
      };
      if (style.styleId !== undefined && style.styleId.length === 0) issues.push(issue('INVALID_ANNOTATION_STYLE', 'Annotation run style IDs must be non-empty.', inline));
      if (style.fontSizeHalfPoints !== undefined && (!Number.isInteger(style.fontSizeHalfPoints) || style.fontSizeHalfPoints <= 0)) issues.push(issue('INVALID_ANNOTATION_STYLE', 'Annotation run sizes must be positive integer half-points.', inline));
      if (style.color && !/^[0-9A-F]{6}$/.test(style.color)) issues.push(issue('INVALID_ANNOTATION_COLOR', 'Annotation colors must be six-digit RGB values.', inline));
      if (style.highlight && !HIGHLIGHTS.has(style.highlight)) issues.push(issue('INVALID_ANNOTATION_HIGHLIGHT', `Unsupported Word highlight ${style.highlight}.`, inline));
      const destination = inline.attributes.href === undefined ? undefined : String(inline.attributes.href);
      if (destination !== undefined && destination.length === 0) issues.push(issue('INVALID_ANNOTATION_HYPERLINK', 'Annotation hyperlink destinations must be non-empty.', inline));
      if (destination !== undefined && inheritedReference) issues.push(issue('INVALID_CROSS_REFERENCE', 'An xref may not hold a hyperlinked annotation-run.', inline));
      for (const nested of inline.children) visit(nested, style, destination, inheritedReference);
    };
    for (const inline of child.children) visit(inline);
    paragraphs.push({ runs });
  }
  if (paragraphs.length === 0) issues.push(issue('EMPTY_ANNOTATION_BODY', 'Annotations require at least one body paragraph.', node));
  return paragraphs;
}

function runFormatFromAttributes(attributes: Record<string, unknown>, node: Node, issues: ValidationIssue[]): RunFormat | undefined {
  const underline = attributes.underline === undefined ? undefined : String(attributes.underline);
  const highlight = attributes.highlight === undefined ? undefined : String(attributes.highlight);
  if (underline !== undefined && underline !== 'single') {
    issues.push(issue('INVALID_RUN_FORMAT', 'underline must be the admitted value "single".', node));
  }
  if (highlight !== undefined && highlight !== 'yellow') {
    issues.push(issue('INVALID_RUN_FORMAT', 'highlight must be the admitted value "yellow".', node));
  }
  if (underline === undefined && highlight === undefined) return undefined;
  return {
    ...(underline === 'single' ? { underline } : {}),
    ...(highlight === 'yellow' ? { highlight } : {}),
  };
}

function retainedFormatFromAttributes(attributes: Record<string, unknown>, node: Node, issues: ValidationIssue[]): RetainedFormat | undefined {
  const underline = attributes.underline === undefined ? undefined : String(attributes.underline);
  const highlight = attributes.highlight === undefined ? undefined : String(attributes.highlight);
  if (underline !== undefined && underline !== 'single' && underline !== 'none') {
    issues.push(issue('INVALID_RETAINED_FORMAT', 'underline must be "single" or "none".', node));
  }
  if (highlight !== undefined && highlight !== 'yellow' && highlight !== 'none') {
    issues.push(issue('INVALID_RETAINED_FORMAT', 'highlight must be "yellow" or "none".', node));
  }
  if (underline === undefined && highlight === undefined) return undefined;
  return {
    ...(underline === 'single' || underline === 'none' ? { underline } : {}),
    ...(highlight === 'yellow' || highlight === 'none' ? { highlight } : {}),
  };
}

function revisedProjectionWithRunFormats(node: Node, issues: ValidationIssue[]): { text: string; spans: RunFormatSpan[]; retainedSpans: RetainedFormatSpan[] } {
  let text = '';
  const spans: RunFormatSpan[] = [];
  const retainedSpans: RetainedFormatSpan[] = [];
  const visit = (current: Node, activeFormat?: 'run-format' | 'retain-format'): void => {
    if (current.type === 'text') {
      text += String(current.attributes.content ?? '');
      return;
    }
    if (current.type === 'softbreak' || current.type === 'hardbreak') {
      text += '\n';
      return;
    }
    if (current.type === 'tag' && current.tag === 'run-format') {
      if (activeFormat) {
        issues.push(issue('NESTED_RUN_FORMAT', 'Inline run-format declarations may not be nested.', current));
      }
      const start = text.length;
      const format = runFormatFromAttributes(current.attributes, current, issues);
      for (const child of current.children) visit(child, 'run-format');
      const end = text.length;
      if (end === start) issues.push(issue('EMPTY_RUN_FORMAT_SPAN', 'Inline run-format declarations require non-empty text.', current));
      if (!format) issues.push(issue('EMPTY_RUN_FORMAT', 'Inline run-format declarations require at least one admitted property.', current));
      if (!activeFormat && end > start && format) spans.push({ start, end, format });
      return;
    }
    if (current.type === 'tag' && current.tag === 'retain-format') {
      if (activeFormat) issues.push(issue('NESTED_RETAINED_FORMAT', 'Inline formatting declarations may not be nested.', current));
      const start = text.length;
      const format = retainedFormatFromAttributes(current.attributes, current, issues);
      for (const child of current.children) visit(child, 'retain-format');
      const end = text.length;
      if (end === start) issues.push(issue('EMPTY_RETAINED_FORMAT_SPAN', 'Inline retain-format declarations require non-empty text.', current));
      if (!format) issues.push(issue('EMPTY_RETAINED_FORMAT', 'Inline retain-format declarations require at least one admitted property.', current));
      if (!activeFormat && end > start && format) retainedSpans.push({ start, end, format });
      return;
    }
    for (const child of current.children) visit(child, activeFormat);
  };
  for (const [index, child] of node.children.entries()) {
    if (index > 0 && child.type === 'paragraph' && node.children[index - 1]?.type === 'paragraph') text += '\n\n';
    visit(child);
  }
  return { text, spans, retainedSpans };
}

/** An edit whose operative text sits in `{% before %}`/`{% after %}` state blocks. */
function holdsStateBlocks(node: Node): boolean {
  return node.type === 'tag' && (node.tag === 'change' || node.tag === 'insert-before' || node.tag === 'insert-after');
}

const ONE_LINE_STATE = /\{%\s*(before|after)\s*%\}([\s\S]*?)\{%\s*\/\1\s*%\}/gu;

/**
 * Reads `{% after %}Text.{% /after %}` as the state block it means. Markdoc
 * parses a tag that shares its line with text as inline content, so a one-line
 * state arrives inside a paragraph instead of as a child of the edit. Replace
 * such a paragraph with its states, each shaped like the multi-line form.
 *
 * The paragraph is replaced only when its source holds nothing but states and
 * the white space between them. Any other paragraph stays where it is, and
 * validateTextBodies reports it as TEXT_OUTSIDE_STATE.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1975
 */
function liftOneLineStates(ast: Node, source: string): void {
  const lines = source.split(/\r\n?|\n/u);
  for (const node of ast.children) {
    if (!holdsStateBlocks(node)) continue;
    node.children = node.children.flatMap((child) => {
      if (child.type !== 'paragraph' || !child.location) return [child];
      return oneLineStates(child, lines.slice(child.location.start.line, child.location.end.line).join('\n')) ?? [child];
    });
  }
}

/**
 * Rejects a line the parser drops. Markdown takes a link definition
 * (`[name]: target`) out of the text and leaves no node for it, so an author's
 * line would vanish without an error, and a body holding nothing else would
 * read as empty, which deletes the paragraph.
 */
function rejectDroppedLines(ast: Node, source: string, issues: ValidationIssue[]): void {
  const lines = source.split(/\r\n?|\n/u);
  for (const node of ast.children) {
    if (node.type !== 'tag') continue;
    const covered = new Set<number>();
    for (const child of [node, ...node.walk()]) {
      // `lines` holds [start, end) pairs: one for each of a tag's own tags, one for any other block.
      for (let pair = 0; pair + 1 < child.lines.length; pair += 2) {
        for (let line = child.lines[pair]!; line < child.lines[pair + 1]!; line += 1) covered.add(line);
      }
    }
    for (let line = Math.min(...node.lines); line < Math.max(...node.lines); line += 1) {
      if (covered.has(line) || !lines[line]?.trim()) continue;
      issues.push({
        code: 'UNSUPPORTED_TEXT_SYNTAX',
        message: 'Markdown reads this line as a link definition and drops it. Remove it, or write \\[ for its first bracket to keep it as text.',
        line: line + 1,
      });
    }
  }
}

function oneLineStates(paragraph: Node, source: string): Node[] | undefined {
  // The source decides, not the parsed text: there `&#32;` is already a space.
  if (/[^ \t\n]/u.test(source.replace(ONE_LINE_STATE, ''))) return undefined;
  const bodies = Array.from(source.matchAll(ONE_LINE_STATE), (match) => match[2]!);
  // A tag that ends or starts its line is the multi-line form, half written.
  if (bodies.some((body) => /^\s*\n|\n\s*$/u.test(body))) return undefined;
  const states = paragraph.children.flatMap((inline) => inline.children).filter((child) => child.type === 'tag');
  if (states.length !== bodies.length || states.some((state) => state.tag !== 'before' && state.tag !== 'after')) return undefined;
  for (const [index, state] of states.entries()) {
    trimEdges(state.children, bodies[index]!);
    if (state.children.length === 0) continue;
    const inline = new Markdoc.Ast.Node('inline', {}, state.children);
    const block = new Markdoc.Ast.Node('paragraph', {}, [inline]);
    inline.location = state.location;
    block.location = state.location;
    state.children = [block];
  }
  return states;
}

/**
 * Drops the literal white space Markdown strips from the edges of a paragraph.
 * An encoded edge space (`&#32;`, which import writes) is text and stays.
 */
function trimEdges(nodes: Node[], source: string): void {
  const trim = (node: Node | undefined, literal: number, side: 'start' | 'end'): void => {
    if (literal === 0 || node?.type !== 'text') return;
    const text = String(node.attributes.content ?? '');
    const blank = text.length - (side === 'start' ? text.trimStart() : text.trimEnd()).length;
    const count = Math.min(literal, blank);
    node.attributes.content = side === 'start' ? text.slice(count) : text.slice(0, text.length - count);
    if (node.attributes.content === '') nodes.splice(nodes.indexOf(node), 1);
  };
  trim(nodes[0], source.length - source.trimStart().length, 'start');
  trim(nodes.at(-1), source.length - source.trimEnd().length, 'end');
}

export function parseMarkdoc(source: string): ValidationResult {
  const ast = Markdoc.parse(source);
  const issues: ValidationIssue[] = Markdoc.validate(ast, markdocConfig)
    .filter((entry) => entry.error.level === 'error' || entry.error.level === 'critical')
    .map((entry) => ({
      code: entry.error.id,
      message: entry.error.message,
      line: entry.lines?.[0] === undefined ? undefined : entry.lines[0] + 1,
    }));

  // Nothing emits Markdoc validation warnings today: the last producer,
  // DEPRECATED_EDIT_ATTRIBUTE, became the REMOVED_EDIT_ATTRIBUTE error (#1106).
  // The channel stays because `warnings` is part of the public
  // ValidationResult shape and `requireMarkdoc` forwards it to `onWarning`.
  const warnings: ValidationIssue[] = [];
  // After Markdoc.validate, which reads the errors on the nodes this replaces.
  rejectDroppedLines(ast, source, issues);
  liftOneLineStates(ast, source);
  validateTextBodies(ast, issues);

  let descriptor: MarkdocEditIR['source'] | undefined;
  let compilation: CompilationProfile | undefined;
  const scaffold: SourceParagraph[] = [];
  const stories: StoryDeclaration[] = [];
  const storyScaffold: SourceParagraph[] = [];
  const storyReadOnly: ReadOnlyStoryParagraph[] = [];
  const operations: MarkdocEditIR['operations'] = [];
  const rationales: Rationale[] = [];
  const annotations: CanonicalAnnotation[] = [];
  const requirements: DraftRequirement[] = [];
  const waivers: RequirementWaiver[] = [];
  const changeSets: AtomicChangeSet[] = [];
  const assertions: DraftAssertion[] = [];
  const sourceIds = new Set<string>();
  const operationIds = new Set<string>();
  const requirementIds = new Set<string>();
  const changeSetIds = new Set<string>();
  const assertionIds = new Set<string>();

  for (const node of ast.children) {
    if (node.type === 'comment') continue;
    if (node.type !== 'tag' || !node.tag) {
      issues.push(issue('TOP_LEVEL_TAG_REQUIRED', 'Canonical Markdoc permits only declared top-level tags.', node));
      continue;
    }
    const a = node.attributes;
    if (node.tag === 'source') {
      if (descriptor) issues.push(issue('DUPLICATE_SOURCE', 'Exactly one source tag is required.', node));
      descriptor = { sha256: String(a.sha256 ?? ''), paragraphs: Number(a.paragraphs) };
      continue;
    }
    if (node.tag === 'story') {
      const id = String(a.id ?? '');
      const bindings = commaList(a.bindings);
      if (stories.some((story) => story.id === id)) issues.push(issue('DUPLICATE_STORY', `Story ${id} is declared more than once.`, node));
      if (!/^story-(?:header|footer)-[a-f0-9]+$/u.test(id)) issues.push(issue('INVALID_STORY_ID', `Story ${id} requires a deterministic opaque ID.`, node));
      if (bindings.length === 0 || bindings.some((binding) => !/^\d+:(?:default|first|even)$/u.test(binding))
        || new Set(bindings).size !== bindings.length || bindings.join(',') !== [...bindings].sort((left, right) => {
          const [leftOrdinal] = left.split(':');
          const [rightOrdinal] = right.split(':');
          return Number(leftOrdinal) - Number(rightOrdinal) || left.localeCompare(right);
        }).join(',')) {
        issues.push(issue('INVALID_STORY_BINDINGS', `Story ${id} requires a complete sorted binding closure.`, node));
      }
      const paragraphs = Number(a.paragraphs);
      if (!Number.isSafeInteger(paragraphs) || paragraphs < 0) issues.push(issue('INVALID_STORY_PARAGRAPHS', `Story ${id} has an invalid paragraph count.`, node));
      const readOnlyParagraphs = a.readonly === undefined ? undefined : Number(a.readonly);
      if (readOnlyParagraphs !== undefined && (!Number.isSafeInteger(readOnlyParagraphs) || readOnlyParagraphs < 0)) {
        issues.push(issue('INVALID_STORY_PARAGRAPHS', `Story ${id} has an invalid read-only paragraph count.`, node));
      }
      stories.push({ id, kind: a.kind as StoryDeclaration['kind'], bindings, fingerprint: String(a.fingerprint ?? ''), paragraphs,
        ...(readOnlyParagraphs === undefined ? {} : { readOnlyParagraphs }) });
      continue;
    }
    if (node.tag === 'readonly') {
      assertNoNestedTags(node, issues);
      const ordinal = Number(a.ordinal);
      if (!Number.isSafeInteger(ordinal) || ordinal < 0) issues.push(issue('INVALID_STORY_ORDINAL', 'Read-only story paragraphs require a non-negative ordinal.', node));
      storyReadOnly.push({ story: String(a.story ?? ''), ordinal, fingerprint: String(a.fingerprint ?? ''),
        reason: String(a.reason ?? ''), text: textProjection(node, 'original') });
      continue;
    }
    if (node.tag === 'compilation') {
      if (compilation) issues.push(issue('DUPLICATE_COMPILATION_PROFILE', 'At most one compilation tag is permitted.', node));
      const revisionAuthor = a['revision-author'] === undefined ? undefined : String(a['revision-author']).trim();
      const commentAuthor = a['comment-author'] === undefined ? undefined : String(a['comment-author']).trim();
      const commentInitials = a['comment-initials'] === undefined ? undefined : String(a['comment-initials']).trim();
      const buildDate = a['build-date'] === undefined ? undefined : String(a['build-date']);
      if (revisionAuthor !== undefined && !revisionAuthor) issues.push(issue('INVALID_COMPILATION_IDENTITY', 'revision-author must be non-empty.', node));
      if (commentAuthor !== undefined && !commentAuthor) issues.push(issue('INVALID_COMPILATION_IDENTITY', 'comment-author must be non-empty.', node));
      if (commentInitials !== undefined && !commentInitials) issues.push(issue('INVALID_COMPILATION_IDENTITY', 'comment-initials must be non-empty.', node));
      if ((commentAuthor === undefined) !== (commentInitials === undefined)) {
        issues.push(issue('INCOMPLETE_COMMENT_IDENTITY', 'comment-author and comment-initials must be declared together.', node));
      }
      if (buildDate !== undefined && (!Number.isFinite(Date.parse(buildDate)) || new Date(buildDate).toISOString() !== buildDate)) {
        issues.push(issue('INVALID_BUILD_DATE', 'build-date must be a canonical ISO-8601 UTC instant.', node));
      }
      compilation = {
        ...(revisionAuthor === undefined ? {} : { revisionAuthor }),
        ...(commentAuthor === undefined ? {} : { commentAuthor }),
        ...(commentInitials === undefined ? {} : { commentInitials }),
        ...(buildDate === undefined ? {} : { buildDate }),
        externalComments: a['external-comments'] === 'omit' ? 'omit' : 'include',
        annotationPresentation: {
          ...(a['external-notes'] === undefined ? {} : { 'external-facing': { as: a['external-notes'] as 'preserve' | 'comment' | 'footnote' | 'omit' } }),
          ...(a['internal-notes'] === undefined ? {} : { internal: { as: a['internal-notes'] as 'preserve' | 'comment' | 'footnote' | 'omit' } }),
          ...(a['unspecified-notes'] === undefined ? {} : { unspecified: { as: a['unspecified-notes'] as 'preserve' | 'comment' | 'footnote' | 'omit' } }),
        },
      };
      continue;
    }
    if (node.tag === 'rationale') {
      rationales.push({
        operationId: String(a.for ?? ''),
        text: textProjection(node, 'revised').trim(),
        visibility: a.visibility === 'external-facing' ? 'external-facing' : 'internal',
      });
      continue;
    }
    if (node.tag === 'annotation') {
      const id = String(a.id ?? '');
      if (annotations.some((annotation) => annotation.id === id)) issues.push(issue('DUPLICATE_ANNOTATION_ID', `Duplicate annotation ID ${id}.`, node));
      const date = a.date === undefined ? undefined : String(a.date);
      if (date !== undefined && !Number.isFinite(Date.parse(date))) issues.push(issue('INVALID_ANNOTATION_DATE', 'Annotation dates must be valid ISO-8601 instants.', node));
      const annotationEdit = editName(node, issues, false);
      annotations.push({
        id,
        body: annotationBody(node, issues),
        ...(annotationEdit === undefined ? {} : { operationId: annotationEdit }),
        ...(a.author === undefined ? {} : { author: String(a.author) }),
        ...(a.initials === undefined ? {} : { initials: String(a.initials) }),
        ...(date === undefined ? {} : { date }),
        ...(a['reply-parent'] === undefined ? {} : { replyParentId: String(a['reply-parent']) }),
        audience: a.audience as CanonicalAnnotation['audience'],
        semanticRole: a.role as CanonicalAnnotation['semanticRole'],
        sourcePresentation: a['source-presentation'] as CanonicalAnnotation['sourcePresentation'],
        sourceAnchor: annotationAnchor(a, 'source-', node, issues),
        anchor: annotationAnchor(a, '', node, issues),
        ...(a.presentation === undefined ? {} : { presentation: a.presentation as CanonicalAnnotation['presentation'] }),
      });
      continue;
    }
    if (node.tag === 'requirement') {
      assertNoNestedTags(node, issues);
      const id = String(a.id ?? '');
      if (requirementIds.has(id)) issues.push(issue('DUPLICATE_REQUIREMENT', `Duplicate requirement ID ${id}.`, node));
      requirementIds.add(id);
      const satisfiedBy = commaList(a['satisfied-by']);
      if (satisfiedBy.length === 0) issues.push(issue('EMPTY_REQUIREMENT_EDITS', `Requirement ${id} must name at least one satisfying edit.`, node));
      const description = textProjection(node, 'revised').trim();
      if (!description) issues.push(issue('EMPTY_REQUIREMENT_DESCRIPTION', `Requirement ${id} requires a description.`, node));
      if (new Set(satisfiedBy).size !== satisfiedBy.length) issues.push(issue('DUPLICATE_REQUIREMENT_EDIT', `Requirement ${id} repeats a satisfying edit.`, node));
      requirements.push({ id, description, satisfiedBy, mode: a.mode === 'any' ? 'any' : 'all' });
      continue;
    }
    if (node.tag === 'waiver') {
      assertNoNestedTags(node, issues);
      const requirementId = String(a.for ?? '');
      const authority = String(a.authority ?? '').trim();
      const reason = textProjection(node, 'revised').trim();
      if (!authority || !reason) issues.push(issue('INVALID_WAIVER', `Waiver for ${requirementId} requires non-empty authority and reason.`, node));
      waivers.push({ requirementId, authority, reason });
      continue;
    }
    if (node.tag === 'change-set') {
      const id = String(a.id ?? '');
      if (changeSetIds.has(id)) issues.push(issue('DUPLICATE_CHANGE_SET', `Duplicate change-set ID ${id}.`, node));
      changeSetIds.add(id);
      const operationIdsInSet = commaList(editName(node, issues, true, true));
      if (a.atomic !== true) issues.push(issue('NONATOMIC_CHANGE_SET', `Change-set ${id} must declare atomic=true.`, node));
      if (operationIdsInSet.length === 0) issues.push(issue('EMPTY_CHANGE_SET', `Change-set ${id} must name at least one edit.`, node));
      if (new Set(operationIdsInSet).size !== operationIdsInSet.length) issues.push(issue('DUPLICATE_CHANGE_SET_EDIT', `Change-set ${id} repeats an edit.`, node));
      changeSets.push({ id, operationIds: operationIdsInSet });
      continue;
    }
    if (node.tag === 'assert') {
      const id = String(a.id ?? '');
      if (assertionIds.has(id)) issues.push(issue('DUPLICATE_ASSERTION', `Duplicate assertion ID ${id}.`, node));
      assertionIds.add(id);
      const assertedText = String(a.text ?? '');
      if (!assertedText) issues.push(issue('EMPTY_ASSERTION_TEXT', `Assertion ${id} requires non-empty text.`, node));
      assertions.push({ id, kind: a.kind === 'present' ? 'present' : 'absent', text: assertedText });
      continue;
    }
    if (node.tag === 'insert-table-column') {
      const operationId = editName(node, issues, true) ?? '';
      const widthTwips = a['width-twips'];
      const columnIndex = a['column-index'];
      if (!Number.isSafeInteger(widthTwips) || Number(widthTwips) <= 0) {
        issues.push(issue('INVALID_COLUMN_WIDTH', 'width-twips must be a positive safe integer.', node));
      }
      if (columnIndex !== undefined && (!Number.isSafeInteger(columnIndex) || Number(columnIndex) < 0)) {
        issues.push(issue('INVALID_COLUMN_INDEX', 'column-index must be a non-negative safe integer.', node));
      }
      const cells = directTagChildren(node);
      if (node.children.some(child => child.type !== 'tag') || cells.length === 0 || cells.some(cell => cell.tag !== 'column-cell')) {
        issues.push(issue('INVALID_TABLE_COLUMN', 'insert-table-column requires direct column-cell tags only, one per source row.', node));
      }
      operations.push({
        kind: 'insert-table-column', operationId, anchorId: String(a.anchor ?? ''),
        widthTwips: Number(widthTwips),
        ...(columnIndex === undefined ? {} : { columnIndex: Number(columnIndex) }),
        ...(a.landscape === undefined ? {} : { landscape: Boolean(a.landscape) }),
        cells: cells.filter(cell => cell.tag === 'column-cell').map(cell => columnCellParagraphs(cell, issues)),
      });
      if (operationIds.has(operationId)) issues.push(issue('DUPLICATE_EDIT', `Duplicate edit name ${operationId}.`, node));
      operationIds.add(operationId);
      continue;
    }
    if (node.tag === 'insert-table-rows') {
      const operationId = editName(node, issues, true) ?? '';
      if (hasMeaningfulNonTagContent(node)) {
        issues.push(issue('INVALID_TABLE_ROW_BATCH', 'insert-table-rows admits direct row tags only.', node));
      }
      const rowNodes = directTagChildren(node);
      if (rowNodes.length === 0 || rowNodes.some((child) => child.tag !== 'row')) {
        issues.push(issue('INVALID_TABLE_ROW_BATCH', 'insert-table-rows requires one or more direct row tags.', node));
      }
      const rows = rowNodes.filter((child) => child.tag === 'row').map((rowNode, rowIndex) => {
        if (hasMeaningfulNonTagContent(rowNode)) {
          issues.push(issue('INVALID_TABLE_ROW', `Table row ${rowIndex} admits direct cell tags only.`, rowNode));
        }
        const cellNodes = directTagChildren(rowNode);
        if (cellNodes.length === 0 || cellNodes.some((child) => child.tag !== 'cell')) {
          issues.push(issue('INVALID_TABLE_ROW', `Table row ${rowIndex} requires one or more direct cell tags.`, rowNode));
        }
        return cellNodes.filter((child) => child.tag === 'cell').map((cellNode, cellIndex) => {
          const value = cellNode.attributes.text;
          if (typeof value !== 'string') {
            issues.push(issue('INVALID_TABLE_CELL_TEXT', `Table row ${rowIndex} cell ${cellIndex} text must be a string.`, cellNode));
            return '';
          }
          if (/[\r\n\t]/u.test(value)) {
            issues.push(issue('INVALID_TABLE_CELL_TEXT', `Table row ${rowIndex} cell ${cellIndex} text cannot contain CR, LF, or tab.`, cellNode));
          }
          return value;
        });
      });
      const widths = new Set(rows.map((row) => row.length));
      if (widths.size > 1) issues.push(issue('INCONSISTENT_TABLE_ROW_WIDTH', 'Every inserted row must contain the same number of cells.', node));
      operations.push({
        kind: 'insert-table-rows',
        operationId,
        anchorId: String(a.anchor ?? ''),
        relativePosition: a.position === 'before' ? 'BEFORE' : 'AFTER',
        rows,
      });
      if (operationIds.has(operationId)) issues.push(issue('DUPLICATE_EDIT', `Duplicate edit name ${operationId}.`, node));
      operationIds.add(operationId);
      continue;
    }
    if (node.tag === 'delete-table-row') {
      const operationId = editName(node, issues, true) ?? '';
      operations.push({
        kind: 'delete-table-row', operationId, anchorId: String(a.anchor ?? ''),
      });
      if (operationIds.has(operationId)) issues.push(issue('DUPLICATE_EDIT', `Duplicate edit name ${operationId}.`, node));
      operationIds.add(operationId);
      continue;
    }
    if (node.tag === 'insert-before' || node.tag === 'insert-after') {
      const children = directTagChildren(node);
      const afterNodes = children.filter((child) => child.tag === 'after');
      if (children.some((child) => child.tag !== 'after') || afterNodes.length !== 1) {
        issues.push(issue('INVALID_INSERT_STATES', 'An insertion requires exactly one clean after block; its before state is empty.', node));
      }
      if (afterNodes.some(hasRevision)) issues.push(issue('REVISION_TAGS_NONCANONICAL', 'The after state contains clean text; inline ins/del belongs only in generated views.', node));
      if (afterNodes.some(hasCrossReference)) issues.push(issue('XREF_UNSUPPORTED_LOCATION', 'An inserted paragraph cannot hold an xref yet; insert the text, then reference it from an existing paragraph.', node));
      const operationId = editName(node, issues, true) ?? '';
      const runFormat = runFormatFromAttributes(a, node, issues);
      const afterProjection = afterNodes[0]
        ? revisedProjectionWithRunFormats(afterNodes[0], issues)
        : { text: '', spans: [], retainedSpans: [] };
      if (runFormat && afterProjection.spans.length > 0) issues.push(issue('CONFLICTING_RUN_FORMAT_SCOPE', 'Use either edit-level or inline run formatting, not both.', node));
      if (runFormat && afterNodes[0]?.children.filter((child) => child.type === 'paragraph').length !== 1) {
        issues.push(issue(
          'AMBIGUOUS_RUN_FORMAT_SCOPE',
          `Edit ${operationId} run formatting requires exactly one generated replacement block.`,
          node,
        ));
      }
      operations.push({
        kind: node.tag,
        ...(a.story === undefined ? {} : { story: String(a.story) }),
        operationId,
        anchorId: String(a.anchor ?? ''),
        revisedText: afterProjection.text,
        styleSourceId: a['style-source'] === undefined ? undefined : String(a['style-source']),
        formatSource: a['format-source'] === undefined ? undefined : String(a['format-source']),
        runFormat,
        runFormatSpans: afterProjection.spans,
        ...(afterProjection.retainedSpans.length ? { retainedFormatSpans: afterProjection.retainedSpans } : {}),
      });
      if (operationIds.has(operationId)) issues.push(issue('DUPLICATE_EDIT', `Duplicate edit name ${operationId}.`, node));
      operationIds.add(operationId);
      continue;
    }

    if (node.tag === 'change') {
      const id = String(a.id ?? '');
      if (sourceIds.has(id)) issues.push(issue('DUPLICATE_SOURCE_ID', `Source paragraph ${id} appears more than once.`, node));
      sourceIds.add(id);
      const children = directTagChildren(node);
      const beforeNodes = children.filter((child) => child.tag === 'before');
      const afterNodes = children.filter((child) => child.tag === 'after');
      if (children.some((child) => child.tag !== 'before' && child.tag !== 'after') || beforeNodes.length !== 1 || afterNodes.length !== 1) {
        issues.push(issue('INVALID_CHANGE_STATES', 'A change requires exactly one before block and one after block.', node));
      }
      const beforeText = beforeNodes[0] ? textProjection(beforeNodes[0], 'original') : '';
      const afterProjection = afterNodes[0]
        ? revisedProjectionWithRunFormats(afterNodes[0], issues)
        : { text: '', spans: [], retainedSpans: [] };
      const afterText = afterProjection.text;
      if (a.story !== undefined && children.some(hasCrossReference)) issues.push(issue('XREF_UNSUPPORTED_LOCATION', 'Header and footer paragraphs cannot hold an xref.', node));
      const beforeReferences = beforeNodes[0] ? crossReferenceSpans(beforeNodes[0], 'original', issues) : [];
      const afterReferences = afterNodes[0] ? crossReferenceSpans(afterNodes[0], 'revised', issues) : [];
      if (beforeNodes.some(hasRunFormat)) issues.push(issue('RUN_FORMAT_OUTSIDE_AFTER', 'Inline run-format declarations are permitted only in the clean after state.', node));
      if (beforeNodes.some(hasRetainedFormat)) issues.push(issue('RETAINED_FORMAT_OUTSIDE_AFTER', 'Inline retain-format declarations are permitted only in the clean after state.', node));
      if (children.some(hasRevision)) issues.push(issue('REVISION_TAGS_NONCANONICAL', 'Before/after states contain clean text; inline ins/del belongs only in generated views.', node));
      const operationId = editName(node, issues, true) ?? '';
      const runFormat = runFormatFromAttributes(a, node, issues);
      if (runFormat && afterProjection.spans.length > 0) issues.push(issue('CONFLICTING_RUN_FORMAT_SCOPE', 'Use either edit-level or inline run formatting, not both.', node));
      if (operationIds.has(operationId)) issues.push(issue('DUPLICATE_EDIT', `Duplicate edit name ${operationId}.`, node));
      operationIds.add(operationId);
      const paragraph: SourceParagraph = {
        ...(a.story === undefined ? {} : { story: String(a.story) }),
        id,
        fingerprint: String(a.fingerprint ?? ''),
        style: String(a.style ?? ''),
        originalText: beforeText,
        revisedText: afterText,
        ...(beforeReferences.length ? { originalCrossReferences: beforeReferences } : {}),
        ...(afterReferences.length ? { revisedCrossReferences: afterReferences } : {}),
      };
      (paragraph.story === undefined ? scaffold : storyScaffold).push(paragraph);
      operations.push(afterText === ''
        ? { kind: 'delete-source', operationId, format: 'inherit-source-paragraph', runFormat, runFormatSpans: afterProjection.spans, ...(afterProjection.retainedSpans.length ? { retainedFormatSpans: afterProjection.retainedSpans } : {}), ...paragraph }
        : {
          kind: 'replace-source',
          operationId,
          format: 'inherit-source-paragraph',
          formatSource: a['format-source'] === undefined ? undefined : String(a['format-source']),
          runFormat,
          runFormatSpans: afterProjection.spans,
          ...(afterProjection.retainedSpans.length ? { retainedFormatSpans: afterProjection.retainedSpans } : {}),
          ...paragraph,
        });
      continue;
    }

    if (node.tag !== 'para' && node.tag !== 'replace-source' && node.tag !== 'delete-source') {
      issues.push(issue('UNSUPPORTED_TOP_LEVEL_TAG', `Unsupported top-level tag ${node.tag}.`, node));
      continue;
    }
    const id = String(a.id ?? '');
    if (sourceIds.has(id)) issues.push(issue('DUPLICATE_SOURCE_ID', `Source paragraph ${id} appears more than once.`, node));
    sourceIds.add(id);
    assertOnlyInlineRevisions(node, issues);
    const originalText = node.tag === 'replace-source' || node.tag === 'delete-source'
      ? ''
      : textProjection(node, 'original');
    const revisedProjection = node.tag === 'delete-source'
      ? { text: '', spans: [] as RunFormatSpan[], retainedSpans: [] as RetainedFormatSpan[] }
      : revisedProjectionWithRunFormats(node, issues);
    const revisedText = revisedProjection.text;
    if (a.story !== undefined && hasCrossReference(node)) issues.push(issue('XREF_UNSUPPORTED_LOCATION', 'Header and footer paragraphs cannot hold an xref.', node));
    const references = node.tag === 'delete-source' ? [] : crossReferenceSpans(node, 'revised', issues);
    const paragraph: SourceParagraph = {
      ...(a.story === undefined ? {} : { story: String(a.story) }),
      id,
      fingerprint: String(a.fingerprint ?? ''),
      style: String(a.style ?? ''),
      originalText,
      ...((node.tag === 'replace-source' || node.tag === 'delete-source') ? { originalTextFromSource: true as const } : {}),
      revisedText,
      // A para's one body is both states; a replace-source's before state is the source's (resolved at compile).
      ...(node.tag === 'para' && references.length ? { originalCrossReferences: references } : {}),
      ...(references.length ? { revisedCrossReferences: references } : {}),
    };
    (paragraph.story === undefined ? scaffold : storyScaffold).push(paragraph);
    const operationId = editName(node, issues, node.tag !== 'para');
    const runFormat = runFormatFromAttributes(a, node, issues);
    if (runFormat && revisedProjection.spans.length > 0) issues.push(issue('CONFLICTING_RUN_FORMAT_SCOPE', 'Use either edit-level or inline run formatting, not both.', node));
    if (node.tag === 'para' && hasRevision(node)) issues.push(issue('INLINE_REVISIONS_NONCANONICAL', `Paragraph ${id} must be represented as clean before/after states.`, node));
    if (!operationId && revisedProjection.spans.length > 0) issues.push(issue('RUN_FORMAT_REQUIRES_EDIT', `Paragraph ${id} cannot declare run formatting without an edit.`, node));
    if (!operationId && revisedProjection.retainedSpans.length > 0) issues.push(issue('RETAINED_FORMAT_REQUIRES_EDIT', `Paragraph ${id} cannot declare retained formatting without an edit.`, node));
    if (!operationId) continue;
    if (operationIds.has(operationId)) issues.push(issue('DUPLICATE_EDIT', `Duplicate edit name ${operationId}.`, node));
    operationIds.add(operationId);
    if (node.tag === 'para') {
      operations.push({ kind: 'inline-edit', operationId, runFormat, runFormatSpans: revisedProjection.spans, ...(revisedProjection.retainedSpans.length ? { retainedFormatSpans: revisedProjection.retainedSpans } : {}), ...paragraph });
    } else if (node.tag === 'replace-source') {
      operations.push({
        kind: 'replace-source',
        operationId,
        format: 'inherit-source-paragraph',
        formatSource: a['format-source'] === undefined ? undefined : String(a['format-source']),
        runFormat,
        runFormatSpans: revisedProjection.spans,
        ...(revisedProjection.retainedSpans.length ? { retainedFormatSpans: revisedProjection.retainedSpans } : {}),
        ...paragraph,
      });
    } else {
      operations.push({ kind: 'delete-source', operationId, format: 'inherit-source-paragraph', runFormat, runFormatSpans: revisedProjection.spans, ...(revisedProjection.retainedSpans.length ? { retainedFormatSpans: revisedProjection.retainedSpans } : {}), ...paragraph });
    }
  }

  if (!descriptor) issues.push(issue('MISSING_SOURCE', 'Exactly one source tag is required.'));
  const storyIds = new Set(stories.map((story) => story.id));
  for (const paragraph of storyScaffold) {
    if (!storyIds.has(paragraph.story!)) issues.push(issue('UNDECLARED_STORY', `Paragraph ${paragraph.id} names undeclared story ${paragraph.story}.`));
  }
  for (const paragraph of storyReadOnly) {
    if (!storyIds.has(paragraph.story)) issues.push(issue('UNDECLARED_STORY', `Read-only paragraph names undeclared story ${paragraph.story}.`));
  }
  for (const operation of operations) {
    if ('story' in operation && operation.story !== undefined && !storyIds.has(operation.story)) {
      issues.push(issue('UNDECLARED_STORY', `Edit ${operation.operationId} names undeclared story ${operation.story}.`));
    }
  }
  for (const story of stories) {
    const count = storyScaffold.filter((paragraph) => paragraph.story === story.id).length;
    if (count !== story.paragraphs) issues.push(issue('STORY_SCAFFOLD_DRIFT', `Story ${story.id} declares ${story.paragraphs} paragraphs but projects ${count}.`));
    const readOnlyCount = storyReadOnly.filter((paragraph) => paragraph.story === story.id).length;
    if (readOnlyCount !== (story.readOnlyParagraphs ?? 0)) issues.push(issue('STORY_SCAFFOLD_DRIFT', `Story ${story.id} declares ${story.readOnlyParagraphs ?? 0} read-only paragraphs but projects ${readOnlyCount}.`));
  }
  for (const rationale of rationales) {
    if (!operationIds.has(rationale.operationId)) {
      issues.push(issue('ORPHAN_RATIONALE', `Rationale targets unknown edit ${rationale.operationId}.`));
    }
  }
  for (const annotation of annotations) {
    if (annotation.operationId && !operationIds.has(annotation.operationId)) issues.push(issue('ORPHAN_ANNOTATION_EDIT', `Annotation ${annotation.id} targets unknown edit ${annotation.operationId}.`));
    if (annotation.replyParentId && !annotations.some((parent) => parent.id === annotation.replyParentId)) issues.push(issue('ORPHAN_ANNOTATION_REPLY', `Annotation ${annotation.id} targets unknown reply parent ${annotation.replyParentId}.`));
  }
  const annotationById = new Map(annotations.map((annotation) => [annotation.id, annotation]));
  for (const annotation of annotations) {
    const seen = new Set<string>();
    let current: CanonicalAnnotation | undefined = annotation;
    while (current) {
      if (seen.has(current.id)) {
        issues.push(issue('ANNOTATION_REPLY_CYCLE', `Annotation ${annotation.id} belongs to a cyclic reply thread.`));
        break;
      }
      seen.add(current.id);
      current = current.replyParentId ? annotationById.get(current.replyParentId) : undefined;
    }
  }
  const waiverTargets = new Set<string>();
  for (const waiver of waivers) {
    if (!requirementIds.has(waiver.requirementId)) issues.push(issue('ORPHAN_WAIVER', `Waiver targets unknown requirement ${waiver.requirementId}.`));
    if (waiverTargets.has(waiver.requirementId)) issues.push(issue('MULTIPLE_WAIVERS', `Requirement ${waiver.requirementId} has more than one waiver.`));
    waiverTargets.add(waiver.requirementId);
  }
  const rationaleTargets = new Set<string>();
  for (const [rationaleIndex, rationale] of rationales.entries()) {
    const target = `${rationale.operationId}\u0000${rationale.visibility}`;
    if (rationaleTargets.has(target)) {
      issues.push(issue(
        'DUPLICATE_RATIONALE_VISIBILITY',
        `Edit ${rationale.operationId} has more than one ${rationale.visibility} rationale.`,
      ));
    }
    rationaleTargets.add(target);
    const operation = operations.find((candidate) => candidate.operationId === rationale.operationId);
    if (operation) {
      const paragraphId = 'anchorId' in operation ? operation.anchorId : operation.id;
      const offset = operation.kind === 'insert-after'
        ? (scaffold.find((paragraph) => paragraph.id === paragraphId)?.originalText.length ?? 0)
        : 0;
      const anchor: AnnotationAnchor = operation.kind === 'insert-before' || operation.kind === 'insert-after'
        ? { kind: 'point', point: { paragraphId, offset } }
        : operation.kind === 'insert-table-rows' || operation.kind === 'delete-table-row' || operation.kind === 'insert-table-column'
          ? { kind: 'point', point: { paragraphId, offset: 0 } }
          : { kind: 'range', start: { paragraphId, offset: 0 }, end: { paragraphId, offset: operation.revisedText.length } };
      annotations.push({
        id: `rationale:${rationale.operationId}:${rationale.visibility}:${rationaleIndex}`,
        operationId: rationale.operationId,
        body: [{ runs: [{ text: rationale.text }] }],
        audience: rationale.visibility,
        semanticRole: 'drafting-note',
        sourcePresentation: 'authored',
        sourceAnchor: anchor,
        anchor,
      });
    }
  }
  if (issues.length > 0 || !descriptor) return { valid: false, issues, warnings };
  return {
    valid: true,
    ir: { version: IR_VERSION, source: descriptor, scaffold, ...(stories.length ? { stories, storyScaffold, storyReadOnly } : {}), operations, rationales, annotations, compilation, requirements, waivers, changeSets, assertions },
    warnings,
  };
}

/** Non-fatal diagnostics are reported through
 * `onWarning`; callers that ignore them still get the IR.
 */
export function requireMarkdoc(source: string, options: { onWarning?: (warning: ValidationIssue) => void } = {}): MarkdocEditIR {
  const result = parseMarkdoc(source);
  if (!result.valid) throw new DocxMarkdocError('INVALID_MARKDOC', 'Markdoc validation failed.', result.issues);
  for (const warning of result.warnings) options.onWarning?.(warning);
  return result.ir;
}

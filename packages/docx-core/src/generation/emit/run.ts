/**
 * Inline-run emitter.
 *
 * Shipped: text runs with full RunProps formatting, tab and break runs,
 * footnote reference runs, cross-reference (REF) fields, and complete
 * five-part complex fields. A FieldSpec compiles to
 * begin → instruction text → separate → cached result → end so reading
 * applications always display a value without recomputation prompts — the
 * required `cachedResult` makes the no-recovery-dialog property
 * unrepresentable-by-omission. `w:dirty` is never set (it triggers
 * update-fields prompts in some readers).
 */

import { createWmlElement, createWmlTextElement } from '../../primitives/dom-helpers.js';
import { buildFootnoteReferenceRun } from '../../primitives/footnote-shapes.js';
import { W } from '../../primitives/namespaces.js';
import { GenerationInternalError } from '../errors.js';
import type { CrossReferenceSpec, FieldSpec, InlineSpec, PageReferenceSpec, RunProps, TableOfContentsEntrySpec, TableOfContentsFieldSpec } from '../types.js';
import type { BlockEmitContext } from './emit-context.js';
import { buildRunPropsElement } from './properties.js';

/**
 * Instruction text per supported field, with canonical surrounding spaces.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.44
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.42
 */
const FIELD_INSTRUCTION_TEXT: Record<FieldSpec['field'], string> = {
  PAGE: ' PAGE ',
  NUMPAGES: ' NUMPAGES ',
};

function makeRun(doc: Document, props: RunProps, ctx: BlockEmitContext | undefined, ...children: Element[]): Element {
  return makeStyledRun(doc, props, undefined, ctx, ...children);
}

/** A run with run properties and, when given, a character style (`w:rStyle`). */
function makeStyledRun(doc: Document, props: RunProps, characterStyleId: string | undefined, ctx: BlockEmitContext | undefined, ...children: Element[]): Element {
  const run = createWmlElement(doc, W.r);
  const rPr = buildRunPropsElement(doc, props, { themeColorValues: ctx?.themeColorValues, ...(characterStyleId === undefined ? {} : { characterStyleId }) });
  if (rPr) run.appendChild(rPr);
  for (const child of children) run.appendChild(child);
  return run;
}

/**
 * Five sibling runs per field: fldChar begin, preserved-space instruction
 * text, fldChar separate, the cached result, fldChar end.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 */
function buildFieldRuns(doc: Document, field: FieldSpec, ctx?: BlockEmitContext): Element[] {
  const instr = createWmlElement(doc, W.instrText);
  instr.setAttribute('xml:space', 'preserve');
  instr.appendChild(doc.createTextNode(FIELD_INSTRUCTION_TEXT[field.field]));

  return [
    makeRun(doc, field, ctx, createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'begin' })),
    makeRun(doc, field, ctx, instr),
    makeRun(doc, field, ctx, createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'separate' })),
    makeRun(doc, field, ctx, createWmlTextElement(doc, field.cachedResult)),
    makeRun(doc, field, ctx, createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'end' })),
  ];
}

/** The number switch of each number form. */
const NUMBER_SWITCHES: Record<NonNullable<CrossReferenceSpec['number']>, string> = {
  fullContext: '\\w',
  paragraph: '\\n',
  relative: '\\r',
  bare: '\\w \\t',
};

/**
 * The REF instruction of a cross-reference, with canonical surrounding
 * spaces. A number reference carries its number switch, `\w` (full context),
 * `\n` (paragraph number) or `\r` (relative context), and a bare one `\w \t`
 * (full context, its words suppressed); a text reference
 * carries none, so its result
 * is the bookmarked text. Every form ends with `\h`, a hyperlink to the
 * bookmark. Each shape names one {@link CrossReferenceSpec} form, so the
 * instruction alone tells a reader which was written.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.51
 */
export function crossReferenceInstruction(reference: Pick<CrossReferenceSpec, 'bookmark' | 'show' | 'number'>): string {
  if (reference.show === 'text') return ` REF ${reference.bookmark} \\h `;
  return ` REF ${reference.bookmark} ${NUMBER_SWITCHES[reference.number ?? 'fullContext']} \\h `;
}

/**
 * A cross-reference: the same complex field over the REF instruction of
 * {@link crossReferenceInstruction}. The resolver supplies the result with
 * what Word shows after updating fields: one run holding the target's
 * number, or a copy of each text run the target's bookmark encloses. A
 * character style goes on every run of the field, as its direct formatting
 * does, so the formatting stays when a reader rebuilds the result.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.51
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.29
 */
function buildCrossReferenceRuns(doc: Document, reference: CrossReferenceSpec, ctx?: BlockEmitContext): Element[] {
  if (!ctx?.crossReferences) {
    throw new GenerationInternalError('A cross-reference reached the run emitter in a story that cannot carry one');
  }
  const { kind: _kind, bookmark, show, number, characterStyleId, ...props } = reference;
  void _kind;
  const target = { bookmark, ...(show === undefined ? {} : { show }), ...(number === undefined ? {} : { number }) };
  const instr = createWmlElement(doc, W.instrText);
  instr.setAttribute('xml:space', 'preserve');
  instr.appendChild(doc.createTextNode(crossReferenceInstruction(target)));
  const run = (...children: Element[]) => makeStyledRun(doc, props, characterStyleId, ctx, ...children);
  return [
    run(createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'begin' })),
    run(instr),
    run(createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'separate' })),
    ...ctx.crossReferences.result(run(), target),
    run(createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'end' })),
  ];
}

function instructionRun(doc: Document, text: string): Element {
  const instr = createWmlElement(doc, W.instrText);
  instr.setAttribute('xml:space', 'preserve');
  instr.appendChild(doc.createTextNode(text));
  return makeRun(doc, {}, undefined, instr);
}

/**
 * The instruction of a table of contents built from TC entries of the given
 * levels, with canonical surrounding spaces: without page numbers (`\n`),
 * or, with `pageNumbers`, without that switch, so a reader that updates the
 * field writes each entry's page number as this instruction's cached result
 * already shows it.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.68
 */
export function tableOfContentsInstruction(field: TableOfContentsFieldSpec): string {
  return ` TOC \\f \\l "${field.levels.from}-${field.levels.to}" ${field.pageNumbers ? '' : '\\n '}`;
}

/**
 * The instruction of a page reference, with canonical surrounding spaces:
 * `PAGEREF <bookmark> \h`, the page number of the bookmark, hyperlinked to
 * it, as Word writes the page numbers of its own tables of contents.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
 */
export function pageReferenceInstruction(reference: Pick<PageReferenceSpec, 'bookmark'>): string {
  return ` PAGEREF ${reference.bookmark} \\h `;
}

/**
 * A page reference: begin, the PAGEREF instruction, separate, the cached
 * result (no result run when it is empty) and end.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 */
function buildPageReferenceRuns(doc: Document, reference: PageReferenceSpec): Element[] {
  return [
    makeRun(doc, {}, undefined, createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'begin' })),
    instructionRun(doc, pageReferenceInstruction(reference)),
    makeRun(doc, {}, undefined, createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'separate' })),
    ...(reference.cachedResult === '' ? [] : [makeRun(doc, {}, undefined, createWmlTextElement(doc, reference.cachedResult))]),
    makeRun(doc, {}, undefined, createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'end' })),
  ];
}

/**
 * The instruction of a TC entry, with canonical surrounding spaces.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.63
 */
export function tableOfContentsEntryInstruction(entry: Pick<TableOfContentsEntrySpec, 'text' | 'level'>): string {
  return ` TC "${entry.text}" \\l ${entry.level} `;
}

/**
 * The runs that open a table of contents: fldChar begin, the TOC
 * instruction and fldChar separate. The cached result follows as the
 * paragraphs' own runs, and {@link buildTableOfContentsEndRun} closes it in
 * the last of them.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.68
 */
export function buildTableOfContentsBeginRuns(doc: Document, field: TableOfContentsFieldSpec): Element[] {
  return [
    makeRun(doc, {}, undefined, createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'begin' })),
    instructionRun(doc, tableOfContentsInstruction(field)),
    makeRun(doc, {}, undefined, createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'separate' })),
  ];
}

/** The fldChar end that closes a table of contents. */
export function buildTableOfContentsEndRun(doc: Document): Element {
  return makeRun(doc, {}, undefined, createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'end' }));
}

/**
 * A TC entry: fldChar begin, the TC instruction, fldChar end. A TC field has
 * no result, so it shows nothing.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.63
 */
function buildTableOfContentsEntryRuns(doc: Document, entry: TableOfContentsEntrySpec): Element[] {
  return [
    makeRun(doc, {}, undefined, createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'begin' })),
    instructionRun(doc, tableOfContentsEntryInstruction(entry)),
    makeRun(doc, {}, undefined, createWmlElement(doc, W.fldChar, { 'w:fldCharType': 'end' })),
  ];
}

/**
 * Build the w:r element(s) for one inline spec node. A span-level drafting
 * note's edges write comment range markers and the comment reference run.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
 */
export function buildInlineRuns(doc: Document, inline: InlineSpec, ctx?: BlockEmitContext): Element[] {
  switch (inline.kind) {
    case 'text': {
      const { kind: _kind, text, characterStyleId, ...props } = inline;
      void _kind;
      return [makeStyledRun(doc, props, characterStyleId, ctx, createWmlTextElement(doc, text))];
    }
    case 'field':
      return buildFieldRuns(doc, inline, ctx);
    case 'crossReference':
      return buildCrossReferenceRuns(doc, inline, ctx);
    case 'tableOfContentsEntry':
      return buildTableOfContentsEntryRuns(doc, inline);
    case 'pageReference':
      return buildPageReferenceRuns(doc, inline);
    case 'tab': {
      const { kind: _kind, characterStyleId, ...props } = inline;
      void _kind;
      return [makeStyledRun(doc, props, characterStyleId, ctx, createWmlElement(doc, W.tab))];
    }
    case 'break': {
      const attrs = inline.breakType === 'page' ? { 'w:type': 'page' } : undefined;
      return [makeRun(doc, {}, ctx, createWmlElement(doc, W.br, attrs))];
    }
    case 'footnote': {
      // The note body is collected here and emitted to word/footnotes.xml
      // once the body story is complete; the reference mark stays inline.
      if (!ctx?.footnotes) {
        throw new GenerationInternalError('A footnote reached the run emitter in a story that cannot carry footnotes');
      }
      return [buildFootnoteReferenceRun(doc, ctx.footnotes.allocate(inline))];
    }
    case 'commentRange': {
      // A span-level drafting note (§ 17.13.4.4 / .3 / .5): the range start
      // markers open where the span starts; at its end each range closes and
      // its reference run follows. Absent a collector (notes disabled) the
      // span writes nothing, as a paragraph-level note does.
      if (!ctx?.notes) return [];
      if (inline.edge === 'start') {
        return ctx.notes.openRange(inline.key, inline.notes ?? []).map((id) => createWmlElement(doc, W.commentRangeStart, { 'w:id': String(id) }));
      }
      const ids = ctx.notes.closeRange(inline.key);
      return [
        ...ids.map((id) => createWmlElement(doc, W.commentRangeEnd, { 'w:id': String(id) })),
        ...ids.map((id) => {
          const reference = createWmlElement(doc, W.r);
          reference.appendChild(createWmlElement(doc, W.commentReference, { 'w:id': String(id) }));
          return reference;
        }),
      ];
    }
    default:
      throw new GenerationInternalError(
        `Inline kind '${(inline as { kind: string }).kind}' reached the run emitter without a shipped emitter`,
      );
  }
}

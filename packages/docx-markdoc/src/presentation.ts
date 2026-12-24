import { DocxDocument, buildParagraphIndex, findParagraphByBookmarkId } from '@usejunior/docx-core';
import { createRevisionContext } from '@usejunior/docx-core/revisions';
import { DocxMarkdocError } from './errors.js';
import { referenceInstruction } from './xref.js';
import { sha256 } from './hash.js';
import type {
  AnnotationAnchor,
  AnnotationPresentation,
  AnnotationPresentationProfile,
  AnnotationPresentationRule,
  AnnotationRun,
  AnnotationRunStyle,
  CanonicalAnnotation,
  EditOperation,
  MarkdocEditIR,
} from './types.js';

const HIGHLIGHTS = new Set(['black', 'blue', 'cyan', 'green', 'magenta', 'red', 'yellow', 'white', 'darkBlue', 'darkCyan', 'darkGreen', 'darkMagenta', 'darkRed', 'darkYellow', 'darkGray', 'lightGray', 'none']);

function normalizeStyle(style: AnnotationRunStyle | undefined, path: string): AnnotationRunStyle | undefined {
  if (!style) return undefined;
  if (style.styleId !== undefined && style.styleId.length === 0) throw new DocxMarkdocError('INVALID_ANNOTATION_STYLE', `${path}.styleId must be non-empty.`);
  if (style.fontSizeHalfPoints !== undefined && (!Number.isInteger(style.fontSizeHalfPoints) || style.fontSizeHalfPoints <= 0)) throw new DocxMarkdocError('INVALID_ANNOTATION_STYLE', `${path}.fontSizeHalfPoints must be a positive integer.`);
  const color = style.color?.toUpperCase();
  if (color && !/^[0-9A-F]{6}$/.test(color)) throw new DocxMarkdocError('INVALID_ANNOTATION_COLOR', `${path}.color must be six-digit RGB.`);
  if (style.highlight && !HIGHLIGHTS.has(style.highlight)) throw new DocxMarkdocError('INVALID_ANNOTATION_HIGHLIGHT', `${path}.highlight is not a Word highlight value.`);
  return { ...style, ...(color ? { color } : {}) };
}

function normalizeRuns(runs: AnnotationRun[] | undefined, path: string): AnnotationRun[] | undefined {
  return runs?.map((run, index) => {
    if (typeof run.text !== 'string') throw new DocxMarkdocError('INVALID_ANNOTATION_RUN', `${path}[${index}].text must be a string.`);
    if (run.hyperlink !== undefined && (!run.hyperlink || typeof run.hyperlink.destination !== 'string' || run.hyperlink.destination.length === 0)) {
      throw new DocxMarkdocError('INVALID_ANNOTATION_HYPERLINK', `${path}[${index}].hyperlink.destination must be a non-empty string.`);
    }
    return {
      text: run.text,
      ...(run.style ? { style: normalizeStyle(run.style, `${path}[${index}].style`) } : {}),
      ...(run.hyperlink ? { hyperlink: { destination: run.hyperlink.destination } } : {}),
    };
  });
}

function normalizeRule(rule: AnnotationPresentationRule, path: string): AnnotationPresentationRule {
  if (!['preserve', 'comment', 'footnote', 'omit'].includes(rule.as)) throw new DocxMarkdocError('INVALID_ANNOTATION_PRESENTATION', `${path}.as is invalid.`);
  return {
    as: rule.as,
    ...(rule.prefix ? { prefix: normalizeRuns(rule.prefix, `${path}.prefix`) } : {}),
    ...(rule.separator ? { separator: normalizeRuns(rule.separator, `${path}.separator`) } : {}),
    ...(rule.bodyStyle ? { bodyStyle: normalizeStyle(rule.bodyStyle, `${path}.bodyStyle`) } : {}),
  };
}

export function normalizeAnnotationPresentationProfile(profile: AnnotationPresentationProfile | undefined): AnnotationPresentationProfile {
  if (!profile) return {};
  const result: AnnotationPresentationProfile = {};
  for (const audience of ['internal', 'external-facing', 'unspecified'] as const) {
    const rule = profile[audience];
    if (rule) result[audience] = normalizeRule(rule, audience);
  }
  return result;
}

function projectedAs(annotation: CanonicalAnnotation, profile: AnnotationPresentationProfile): AnnotationPresentation {
  const requested = annotation.presentation ?? profile[annotation.audience]?.as;
  if (!requested) throw new DocxMarkdocError('UNROUTED_ANNOTATION', `Annotation ${annotation.id} has no presentation rule.`, { annotationId: annotation.id });
  if (!annotation.presentation && annotation.semanticRole !== 'drafting-note') {
    const source = annotation.sourcePresentation === 'authored' ? 'comment' : annotation.sourcePresentation;
    if (requested === 'omit' || (requested !== 'preserve' && requested !== source)) {
      throw new DocxMarkdocError('EXPLICIT_ANNOTATION_DECISION_REQUIRED', `Annotation ${annotation.id} requires an explicit per-annotation decision before conversion or omission.`, { annotationId: annotation.id });
    }
  }
  if (requested !== 'preserve') return requested;
  return annotation.sourcePresentation === 'authored' ? 'comment' : annotation.sourcePresentation;
}

function remapPosition(ir: MarkdocEditIR, position: { paragraphId: string; offset: number }, annotationId: string): { paragraphId: string; offset: number } {
  const operation = ir.operations.find((item): item is Exclude<EditOperation, { anchorId: string }> => !('anchorId' in item) && item.id === position.paragraphId);
  if (!operation || operation.originalText === operation.revisedText) return position;
  const before = operation.originalText;
  const after = operation.revisedText;
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  if (position.offset <= prefix) return position;
  if (position.offset >= before.length - suffix) return { ...position, offset: position.offset + after.length - before.length };
  throw new DocxMarkdocError('ANNOTATION_ANCHOR_AMBIGUOUS', `Annotation ${annotationId} intersects edited text and cannot be remapped unambiguously.`, { annotationId, paragraphId: position.paragraphId, offset: position.offset });
}

function remapAnchor(ir: MarkdocEditIR, annotation: CanonicalAnnotation): AnnotationAnchor {
  if (annotation.operationId?.length) return annotation.anchor;
  if (annotation.anchor.kind === 'point') return { kind: 'point', point: remapPosition(ir, annotation.anchor.point, annotation.id) };
  return { kind: 'range', start: remapPosition(ir, annotation.anchor.start, annotation.id), end: remapPosition(ir, annotation.anchor.end, annotation.id) };
}

function mergedBody(annotation: CanonicalAnnotation, overlay?: AnnotationRunStyle) {
  return annotation.body.map((paragraph) => ({
    runs: paragraph.runs.map((run) => ({
      text: run.text,
      style: { ...(run.style ?? {}), ...(overlay ?? {}) },
      ...(run.hyperlink ? { hyperlink: { destination: run.hyperlink.destination } } : {}),
      // A cross-reference goes back as the REF field it was imported from (#1260).
      ...(run.crossReference ? { field: { instruction: referenceInstruction(run.crossReference), key: String(run.crossReference.field) } } : {}),
    })),
  }));
}

function flatText(annotation: CanonicalAnnotation): string {
  return annotation.body.map((paragraph) => paragraph.runs.map((run) => run.text).join('')).join('\n');
}

function anchorsEqual(left: AnnotationAnchor, right: AnnotationAnchor): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'point' && right.kind === 'point') {
    return left.point.paragraphId === right.point.paragraphId && left.point.offset === right.point.offset;
  }
  if (left.kind === 'range' && right.kind === 'range') {
    return left.start.paragraphId === right.start.paragraphId && left.start.offset === right.start.offset
      && left.end.paragraphId === right.end.paragraphId && left.end.offset === right.end.offset;
  }
  return false;
}

function sourceCommentId(annotation: CanonicalAnnotation): number | undefined {
  const match = /^comment:(0|[1-9]\d*)$/u.exec(annotation.id);
  return match ? Number(match[1]) : undefined;
}

function flattenComments(comments: Awaited<ReturnType<DocxDocument['getComments']>>) {
  const flattened = new Map<number, (typeof comments)[number]>();
  const parentIds = new Map<number, number>();
  const visit = (comment: (typeof comments)[number], parentId?: number): void => {
    flattened.set(comment.id, comment);
    if (parentId !== undefined) parentIds.set(comment.id, parentId);
    comment.replies.forEach((reply) => visit(reply, comment.id));
  };
  comments.forEach((comment) => visit(comment));
  return { comments: flattened, parentIds };
}

export type AnnotationProjectionResult = {
  buffer: Buffer;
  profile: AnnotationPresentationProfile;
  profileDigest: string;
  dispositions: Array<{ id: string; audience: CanonicalAnnotation['audience']; as: AnnotationPresentation; lossy: boolean; warning?: string }>;
  warnings: string[];
};

export async function projectAnnotations(buffer: Buffer, ir: MarkdocEditIR, requestedProfile?: AnnotationPresentationProfile): Promise<AnnotationProjectionResult> {
  const profile = normalizeAnnotationPresentationProfile(requestedProfile);
  const annotations = ir.annotations.filter((annotation) => !annotation.id.startsWith('rationale:'));
  const unsorted = annotations.map((annotation) => ({ annotation, as: projectedAs(annotation, profile), anchor: remapAnchor(ir, annotation) }));
  // Resolve reply dependencies before any document mutation.
  const byId = new Map(unsorted.map((item) => [item.annotation.id, item]));
  const pending = new Set(unsorted);
  const planned: typeof unsorted = [];
  while (pending.size > 0) {
    const ready = [...pending].filter((item) => {
      const parentId = item.annotation.replyParentId;
      if (!parentId) return true;
      const parent = byId.get(parentId);
      if (!parent) throw new DocxMarkdocError('ORPHAN_ANNOTATION_REPLY', `Missing reply parent ${parentId}.`);
      if (item.as === 'comment' && parent.as !== 'comment') {
        throw new DocxMarkdocError('ANNOTATION_REPLY_PROJECTION_UNRESOLVABLE', `Comment reply ${item.annotation.id} requires a comment parent.`);
      }
      return !pending.has(parent);
    });
    if (ready.length === 0) throw new DocxMarkdocError('ANNOTATION_REPLY_CYCLE', 'Annotation replies must form an acyclic graph.');
    for (const item of ready) {
      planned.push(item);
      pending.delete(item);
    }
  }
  const preflight = await DocxDocument.load(buffer);
  const documentXml = preflight.getDocumentXmlClone();
  for (const item of planned) {
    const points = item.anchor.kind === 'point' ? [item.anchor.point] : [item.anchor.start, item.anchor.end];
    for (const point of points) {
      const paragraph = findParagraphByBookmarkId(documentXml, point.paragraphId);
      if (!paragraph) throw new DocxMarkdocError('ANNOTATION_ANCHOR_UNRESOLVABLE', `Annotation ${item.annotation.id} targets missing paragraph ${point.paragraphId}.`, { annotationId: item.annotation.id });
      const length = buildParagraphIndex(paragraph).text.length;
      if (point.offset < 0 || point.offset > length) throw new DocxMarkdocError('ANNOTATION_ANCHOR_UNRESOLVABLE', `Annotation ${item.annotation.id} offset ${point.offset} exceeds paragraph length ${length}.`, { annotationId: item.annotation.id });
    }
    if (item.as === 'comment' && item.anchor.kind === 'range' && item.anchor.start.paragraphId !== item.anchor.end.paragraphId) {
      throw new DocxMarkdocError('ANNOTATION_CROSS_PARAGRAPH_COMMENT_UNSUPPORTED', `Annotation ${item.annotation.id} has a cross-paragraph comment range.`, { annotationId: item.annotation.id });
    }
  }

  const document = await DocxDocument.load(buffer);
  const existingThread = flattenComments(await document.getComments());
  const plannedById = new Map(planned.map((item) => [item.annotation.id, item]));
  const individuallyEligible = new Set(planned
    .filter(({ annotation, as, anchor }) => {
      const id = sourceCommentId(annotation);
      const existing = id === undefined ? undefined : existingThread.comments.get(id);
      const parentAnnotation = annotation.replyParentId ? plannedById.get(annotation.replyParentId)?.annotation : undefined;
      const expectedParentId = parentAnnotation ? sourceCommentId(parentAnnotation) : undefined;
      return annotation.sourcePresentation === 'comment'
        && as === 'comment'
        && anchorsEqual(anchor, annotation.sourceAnchor)
        && existing !== undefined
        && existing.author === (annotation.author ?? 'Markdoc')
        && existing.initials === (annotation.initials ?? '')
        && existing.date === (annotation.date ?? '')
        && (!annotation.replyParentId || parentAnnotation !== undefined)
        && existingThread.parentIds.get(id!) === expectedParentId;
    })
    .map(({ annotation }) => annotation.id));
  const eligibleThroughRoot = (annotation: CanonicalAnnotation): boolean => {
    let current = annotation;
    const seen = new Set<string>();
    while (true) {
      if (!individuallyEligible.has(current.id) || seen.has(current.id)) return false;
      seen.add(current.id);
      if (!current.replyParentId) return true;
      const parent = plannedById.get(current.replyParentId)?.annotation;
      if (!parent) return false;
      current = parent;
    }
  };
  const inplaceCommentIds = new Set(planned
    .filter(({ annotation }) => eligibleThroughRoot(annotation))
    .map(({ annotation }) => annotation.id));
  const sourceAnnotationById = new Map<number, CanonicalAnnotation>();
  for (const annotation of annotations) {
    const id = sourceCommentId(annotation);
    if (id !== undefined) sourceAnnotationById.set(id, annotation);
  }
  const sourceAncestorsAreInplace = (annotation: CanonicalAnnotation): boolean => {
    const id = sourceCommentId(annotation);
    if (id === undefined) return false;
    let parentId = existingThread.parentIds.get(id);
    const seen = new Set<number>();
    while (parentId !== undefined) {
      if (seen.has(parentId)) return false;
      seen.add(parentId);
      const sourceParent = sourceAnnotationById.get(parentId);
      if (!sourceParent || !inplaceCommentIds.has(sourceParent.id)) return false;
      parentId = existingThread.parentIds.get(parentId);
    }
    return true;
  };
  const sourceCommentRoots = annotations.filter((annotation) => annotation.sourcePresentation === 'comment' && !annotation.replyParentId && !inplaceCommentIds.has(annotation.id));
  for (const annotation of sourceCommentRoots) {
    const id = sourceCommentId(annotation);
    if (id !== undefined) await document.deleteComment({ commentId: id });
  }
  for (const annotation of annotations.filter((item) => item.sourcePresentation === 'comment' && item.replyParentId && !inplaceCommentIds.has(item.id))) {
    if (!sourceAncestorsAreInplace(annotation)) continue;
    const id = sourceCommentId(annotation);
    if (id !== undefined) await document.deleteComment({ commentId: id });
  }
  for (const annotation of annotations.filter((item) => item.sourcePresentation === 'footnote')) {
    const id = Number(annotation.id.replace(/^footnote:/, ''));
    if (Number.isInteger(id)) await document.deleteFootnote({ noteId: id });
  }

  const commentIds = new Map<string, number>();
  const dispositions: AnnotationProjectionResult['dispositions'] = [];
  const warnings: string[] = [];
  for (const item of planned) {
    const { annotation, as, anchor } = item;
    const threadedLoss = Boolean(annotation.replyParentId) && as !== 'comment';
    const rangeLoss = as === 'footnote' && anchor.kind === 'range';
    const omissionLoss = as === 'omit';
    const pointComment = as === 'comment' && anchor.kind === 'point';
    const warning = threadedLoss
      ? 'Reply topology is not representable in a footnote or omission.'
      : rangeLoss
        ? 'The footnote reference uses the range end; the complete range remains only in the canonical annotation.'
        : omissionLoss
          ? 'The annotation is intentionally absent from this document projection.'
          : pointComment
            ? 'Comment has no selected range and was emitted as a point comment.'
            : undefined;
    dispositions.push({ id: annotation.id, audience: annotation.audience, as, lossy: threadedLoss || rangeLoss || omissionLoss, ...(warning ? { warning } : {}) });
    if (warning) warnings.push(`${annotation.id}: ${warning}`);
    if (as === 'omit') continue;
    const rule = profile[annotation.audience];
    if (inplaceCommentIds.has(annotation.id)) {
      const commentId = sourceCommentId(annotation)!;
      try {
        await document.updateCommentBody({
          commentId,
          text: flatText(annotation),
          body: mergedBody(annotation, rule?.bodyStyle),
        });
      } catch (error) {
        throw new DocxMarkdocError(
          'ANNOTATION_REVISION_TOPOLOGY_UNSUPPORTED',
          `Annotation ${annotation.id} cannot be updated in place without disturbing unsupported comment-body topology.`,
          { annotationId: annotation.id, cause: (error as Error).message },
        );
      }
      commentIds.set(annotation.id, commentId);
      continue;
    }
    if (as === 'footnote') {
      const point = anchor.kind === 'point' ? anchor.point : anchor.end;
      await document.addFootnote({
        paragraphId: point.paragraphId,
        visibleOffset: point.offset,
        text: flatText(annotation),
        presentation: {
          prefixRuns: rule?.prefix,
          separatorRuns: rule?.separator,
          body: mergedBody(annotation, rule?.bodyStyle),
        },
      });
      continue;
    }
    // Only an annotation that did not exist in the source may be emitted as a
    // tracked insertion. A source comment re-emitted here (its anchor, author,
    // initials, date or thread parent changed) was never a tracked change, so
    // its date goes on the definition alone and reject-all keeps it (#961).
    const revisionCtx = annotation.sourcePresentation === 'authored' && annotation.date
      ? createRevisionContext({ author: annotation.author ?? 'Markdoc', date: annotation.date })
      : undefined;
    // A source comment that never carried `w:date` must not gain the compile
    // time on re-emission: `null` tells docx-core to write no `w:date`. Any
    // other annotation keeps the default, so a newly authored comment without
    // a `date=` attribute is still stamped (#1103).
    const date = annotation.sourcePresentation === 'comment' ? (annotation.date ?? null) : annotation.date;
    if (annotation.replyParentId) {
      const parentCommentId = commentIds.get(annotation.replyParentId);
      if (parentCommentId === undefined) throw new DocxMarkdocError('ANNOTATION_REPLY_PROJECTION_UNRESOLVABLE', `Annotation ${annotation.id} reply parent was not emitted as a comment.`, { annotationId: annotation.id });
      const result = await document.addCommentReply({
        parentCommentId,
        author: annotation.author ?? 'Markdoc', initials: annotation.initials, date,
        text: flatText(annotation), body: mergedBody(annotation, rule?.bodyStyle),
      }, revisionCtx);
      commentIds.set(annotation.id, result.commentId);
      continue;
    }
    const start = anchor.kind === 'point' ? anchor.point : anchor.start;
    const end = anchor.kind === 'point' ? anchor.point : anchor.end;
    const result = await document.addComment({
      paragraphId: start.paragraphId, start: start.offset, end: end.offset,
      author: annotation.author ?? 'Markdoc', initials: annotation.initials, date,
      text: flatText(annotation), body: mergedBody(annotation, rule?.bodyStyle),
    }, revisionCtx);
    if (result.widenedToContentControl) {
      warnings.push(`${annotation.id}: The comment was placed ${anchor.kind === 'point' ? 'after' : 'around'} a whole content control instead of in its text: the control holds only text, and Word does not accept a comment inside it.`);
    }
    commentIds.set(annotation.id, result.commentId);
  }
  const output = (await document.toBuffer({ cleanBookmarks: false })).buffer;
  return { buffer: output, profile, profileDigest: sha256(Buffer.from(JSON.stringify(profile))), dispositions, warnings };
}

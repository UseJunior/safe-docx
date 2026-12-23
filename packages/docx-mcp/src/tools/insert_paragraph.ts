import {
  DocxDocument,
  getParagraphRuns,
  SafeDocxError,
  hasHyperlinkTags,
  stripHyperlinkTags,
  stripAllInlineTags,
  type ReplacementPart,
  validateStructuralInsertions,
  collectRunInHeadingIds,
} from '@usejunior/docx-core';
import type { RevisionContext } from '@usejunior/docx-core/revisions';
import { SessionManager, getRevisionContextForSession } from '../session/manager.js';
import { errorMessage } from "../error_utils.js";
import { err, ok, type ToolResponse } from './types.js';
import { RESULT_PREVIEW_CHARS, previewText } from './preview.js';
import { mergeSessionResolutionMetadata, resolveSessionForTool } from './session_resolution.js';
import { preflightAiRevisionMutation } from './ai_revision_guard.js';
import { findHeaderFooterPartForParagraph, insertHeaderFooterParagraph } from './header_footer_edit.js';
import {
  splitTaggedText,
  segmentAddRunProps,
  collectUnknownMarkupTagWarnings,
  type ParsedReplacementSegment,
} from './tag_parser.js';

function mergeAddRunProps(
  a: NonNullable<ReplacementPart['addRunProps']> | null | undefined,
  b: NonNullable<ReplacementPart['addRunProps']> | null | undefined,
): NonNullable<ReplacementPart['addRunProps']> | undefined {
  const out: NonNullable<ReplacementPart['addRunProps']> = { ...a };
  if (b) {
    if (b.bold !== undefined) out.bold = b.bold;
    if (b.italic !== undefined) out.italic = b.italic;
    if (b.underline !== undefined) out.underline = b.underline;
    if (b.highlight !== undefined) out.highlight = b.highlight;
    if (b.fontSize !== undefined) out.fontSize = b.fontSize;
    if (b.fontName !== undefined) out.fontName = b.fontName;
    if (b.color !== undefined) out.color = b.color;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function chooseRunByOverlap(
  runs: Array<{ r: Element; text: string }>,
  start: number,
  end: number,
): Element | null {
  let pos = 0;
  let bestRun: Element | null = null;
  let best = -1;
  for (const run of runs) {
    const runStart = pos;
    const runEnd = pos + run.text.length;
    const overlap = Math.max(0, Math.min(end, runEnd) - Math.max(start, runStart));
    if (overlap > best) {
      best = overlap;
      bestRun = run.r;
    }
    pos = runEnd;
  }
  return bestRun;
}

function headerFormattingToAddRunProps(formatting: unknown): NonNullable<ReplacementPart['addRunProps']> | null {
  if (!formatting || typeof formatting !== 'object') return null;
  const fmt = formatting as { bold?: unknown; italic?: unknown; underline?: unknown };
  const add: NonNullable<ReplacementPart['addRunProps']> = {};
  if (fmt.bold === true) add.bold = true;
  if (fmt.italic === true) add.italic = true;
  if (fmt.underline === true) add.underline = true;
  return Object.keys(add).length > 0 ? add : null;
}

function findHeaderRoleModelAddRunProps(
  doc: Pick<DocxDocument, 'buildDocumentView'>,
  anchorParagraphId: string,
): NonNullable<ReplacementPart['addRunProps']> | null {
  const { nodes } = doc.buildDocumentView({ includeSemanticTags: false });
  const anchorIdx = nodes.findIndex((n) => n.id === anchorParagraphId);
  if (anchorIdx < 0) return null;

  for (let delta = 0; delta < nodes.length; delta++) {
    const candidates = [anchorIdx - delta, anchorIdx + delta];
    for (const idx of candidates) {
      if (idx < 0 || idx >= nodes.length) continue;
      const candidate = nodes[idx]!;
      const add = headerFormattingToAddRunProps(candidate.header_formatting);
      if (add) return add;
    }
  }

  return null;
}

function buildReplacementPartsForInsert(
  segments: ParsedReplacementSegment[],
  templateRun: Element | null,
  headerAddProps: NonNullable<ReplacementPart['addRunProps']> | null,
): ReplacementPart[] | null {
  const parts: ReplacementPart[] = [];

  for (const seg of segments) {
    if (!seg.text) continue;
    const segAdd = mergeAddRunProps(
      segmentAddRunProps(seg),
      seg.header ? headerAddProps : null,
    );

    parts.push({
      text: seg.text,
      templateRun: templateRun ?? undefined,
      addRunProps: segAdd,
    });
  }

  return parts.some((p) => !!p.addRunProps) ? parts : null;
}

type InsertParagraphParams = Pick<
  Parameters<typeof insertParagraph>[1],
  'positional_anchor_node_id' | 'new_string' | 'instruction' | 'position' | 'style_source_id' | 'target_style'
>;

type InsertParagraphPlan =
  | { ok: false; response: ToolResponse }
  | {
      ok: true;
      positionUpper: 'BEFORE' | 'AFTER';
      inputText: string;
      plainParagraphs: string[];
      structuralWarnings: ReturnType<typeof validateStructuralInsertions>;
      mutate: (doc: DocxDocument, activeCtx: RevisionContext | undefined) => ReturnType<DocxDocument['insertParagraph']>;
    };

function failed(code: string, message: string): InsertParagraphPlan {
  return { ok: false, response: err(code, message) };
}

/**
 * Resolve an insert_paragraph request against `doc` (anchor, style source,
 * hyperlink stripping, paragraph splitting, tag parsing) and build the
 * mutation that applies it. The tool runs the mutation on the session
 * document; batch_edit's dry runs run the same plan on a copy, so both apply
 * identical insertion semantics (issue #1478). Body paragraphs only: the tool
 * routes header/footer anchors before planning.
 */
function planInsertParagraph(doc: DocxDocument, params: InsertParagraphParams): InsertParagraphPlan {
  const positionUpper = (params.position ?? 'AFTER').toUpperCase();
  if (positionUpper !== 'BEFORE' && positionUpper !== 'AFTER') {
    return failed('INVALID_POSITION', `Invalid position: ${params.position}. Must be 'BEFORE' or 'AFTER'.`);
  }

  const anchorText = doc.getParagraphTextById(params.positional_anchor_node_id);
  if (anchorText === null) {
    return failed('ANCHOR_NOT_FOUND', `Paragraph ID ${params.positional_anchor_node_id} not found in document`);
  }

  let styleSourceId = params.style_source_id;
  if (!styleSourceId && params.target_style) {
    const { nodes } = doc.buildDocumentView({ includeSemanticTags: false });
    const anchorIdx = nodes.findIndex((n) => n.id === params.positional_anchor_node_id);
    if (anchorIdx >= 0) {
      let bestDist = Infinity;
      let bestId: string | null = null;
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i]!.style === params.target_style) {
          const dist = Math.abs(i - anchorIdx);
          if (dist < bestDist) {
            bestDist = dist;
            bestId = nodes[i]!.id;
          }
        }
      }
      if (bestId) styleSourceId = bestId;
    }
  }

  const structuralWarnings = validateStructuralInsertions(
    doc.buildDocumentView({ includeSemanticTags: false, showFormatting: true }).nodes,
    [{
      operationId: 'insert_paragraph',
      position: positionUpper as 'BEFORE' | 'AFTER',
      anchorId: params.positional_anchor_node_id,
      styleSourceId,
    }],
    { runInHeadingIds: collectRunInHeadingIds(doc.getParagraphs()) },
  );

  let inputText = params.new_string;
  if (hasHyperlinkTags(inputText)) inputText = stripHyperlinkTags(inputText);

  const paragraphInputs = inputText.replace(/\r\n/g, '\n').split(/\n{2,}/);
  let parsedParagraphs: ReturnType<typeof splitTaggedText>[];
  try {
    parsedParagraphs = paragraphInputs.map((p) => splitTaggedText(p));
  } catch (e: unknown) {
    return failed(errorMessage(e), `Tag parse error in new_string: ${errorMessage(e)}`);
  }
  const plainParagraphs = paragraphInputs.map((p) => stripAllInlineTags(p));

  const mutate = (target: DocxDocument, activeCtx: RevisionContext | undefined) => {
    const res = target.insertParagraph({
      positionalAnchorNodeId: params.positional_anchor_node_id,
      relativePosition: positionUpper as 'BEFORE' | 'AFTER',
      newText: plainParagraphs.join('\n\n'),
      styleSourceId: styleSourceId,
    }, activeCtx);

    const needsHeaderRoleModel = parsedParagraphs.some((segs) => segs.some((s) => s.header));
    const headerAddProps = needsHeaderRoleModel
      ? findHeaderRoleModelAddRunProps(target, params.positional_anchor_node_id)
      : null;

    for (let i = 0; i < res.newParagraphIds.length; i++) {
      const newPid = res.newParagraphIds[i]!;
      const segs = parsedParagraphs[i] ?? [];
      const plainText = plainParagraphs[i] ?? '';
      const pEl = target.getParagraphElementById(newPid);
      if (!pEl) continue;
      const runs = getParagraphRuns(pEl);
      const templateRun = chooseRunByOverlap(runs, 0, Math.max(plainText.length, 1)) ?? runs[0]?.r ?? null;

      const replacementParts = buildReplacementPartsForInsert(segs, templateRun, headerAddProps);
      if (!replacementParts || replacementParts.length === 0) continue;
      target.replaceText({ targetParagraphId: newPid, findText: plainText, replaceText: replacementParts });
    }

    return res;
  };

  return { ok: true, positionUpper, inputText, plainParagraphs, structuralWarnings, mutate };
}

/**
 * Apply an insert_paragraph request to a body paragraph outside any session,
 * with the tool's exact semantics. batch_edit uses it to dry-run a batch on a
 * copy. Throws when the request does not apply.
 */
export function applyInsertParagraphToDocument(
  doc: DocxDocument,
  params: InsertParagraphParams,
  ctx: RevisionContext | undefined,
): void {
  const plan = planInsertParagraph(doc, params);
  if (!plan.ok) {
    const error = (plan.response as { error?: { code?: string; message?: string } }).error;
    throw new Error(`${error?.code ?? 'INSERT_ERROR'}: ${error?.message ?? 'insert_paragraph could not be applied'}`);
  }
  plan.mutate(doc, ctx);
}

export async function insertParagraph(
  manager: SessionManager,
  params: {
    file_path?: string;
    positional_anchor_node_id: string;
    new_string: string;
    instruction: string;
    position?: string; // BEFORE|AFTER
    style_source_id?: string;
    target_style?: string;
    /**
     * Internal (not exposed in the MCP tool schema): set by batch_edit, which
     * preflights the whole step sequence once instead of per step.
     */
    skip_ai_revision_preflight?: boolean;
  },
  ctx?: RevisionContext,
): Promise<ToolResponse> {
  try {
    const resolved = await resolveSessionForTool(manager, params, { toolName: 'insert_paragraph' });
    if (!resolved.ok) return resolved.response;
    const { session, metadata } = resolved;
    return await manager.mutateSession(session, async (session) => {
      const revisionCtx = await getRevisionContextForSession(session, ctx);

      const positionUpper = (params.position ?? 'AFTER').toUpperCase();
      if (positionUpper !== 'BEFORE' && positionUpper !== 'AFTER') {
        return err('INVALID_POSITION', `Invalid position: ${params.position}. Must be 'BEFORE' or 'AFTER'.`);
      }

      // A header/footer anchor routes to the story insertion (#1051).
      const storyPart = await findHeaderFooterPartForParagraph(session.doc, session.sessionId, params.positional_anchor_node_id);
      if (storyPart) {
        const storyPreflight = params.skip_ai_revision_preflight
          ? null
          : await preflightAiRevisionMutation(session, revisionCtx, async (previewDoc, previewCtx) => {
            await insertHeaderFooterParagraph(previewDoc, storyPart, params, positionUpper, previewCtx);
          });
        if (storyPreflight?.blocked) return storyPreflight.blocked;
        const story = await insertHeaderFooterParagraph(session.doc, storyPart, params, positionUpper, revisionCtx);
        if ('success' in story) return story;
        manager.markEdited(session);
        return ok(mergeSessionResolutionMetadata({
          success: true,
          file_path: manager.normalizePath(session.originalPath),
          edit_count: session.editCount,
          anchor_paragraph_id: params.positional_anchor_node_id,
          part_name: storyPart,
          new_paragraph_id: story.newParagraphId,
          new_paragraph_ids: story.newParagraphIds,
          position: positionUpper,
          inserted_text: previewText(story.text, RESULT_PREVIEW_CHARS),
          ...(story.styleSourceFallback ? { style_source_warning: `style_source_id '${params.style_source_id}' not found; fell back to anchor paragraph formatting.` } : {}),
        }, metadata));
      }

      const plan = planInsertParagraph(session.doc, params);
      if (!plan.ok) return plan.response;
      const { inputText, plainParagraphs, structuralWarnings, mutate } = plan;

      const revisionPreflight = params.skip_ai_revision_preflight
        ? null
        : await preflightAiRevisionMutation(
            session,
            revisionCtx,
            (doc, activeCtx) => { mutate(doc, activeCtx); },
            undefined,
            // Formatting markup is not part of the construct match, so the gate
            // reads the plain text this insertion adds (issue #687).
            { insertedText: stripAllInlineTags(params.new_string) },
          );
      if (revisionPreflight?.blocked) return revisionPreflight.blocked;

      const res = mutate(session.doc, revisionCtx);

      manager.markEdited(session);

      const responseData: Record<string, unknown> = {
        success: true,
        file_path: manager.normalizePath(session.originalPath),
        edit_count: session.editCount,
        anchor_paragraph_id: params.positional_anchor_node_id,
        new_paragraph_id: res.newParagraphId,
        new_paragraph_ids: res.newParagraphIds,
        position: positionUpper,
        inserted_text: previewText(plainParagraphs.join('\n\n'), RESULT_PREVIEW_CHARS),
      };
      if (structuralWarnings.length > 0) responseData.structural_warnings = structuralWarnings;
      if (res.styleSourceFallback) {
        responseData.style_source_warning = `style_source_id '${params.style_source_id}' not found; fell back to anchor paragraph formatting.`;
      }
      // Same optional `warnings?: string[]` channel #701 gave the other mutating
      // tools; insert_paragraph was left without one, which would have made the
      // convention check unobservable on this path.
      const warnings = [
        ...(revisionPreflight?.warnings ?? []),
        ...collectUnknownMarkupTagWarnings(inputText),
      ];
      if (warnings.length > 0) responseData.warnings = warnings;
      return ok(mergeSessionResolutionMetadata(responseData, metadata));
    });
  } catch (e: unknown) {
    if (e instanceof SafeDocxError && e.code === 'DATA_BOUND_CONTENT_CONTROL') return err(e.code, e.message, e.hint);
    return err('INSERT_ERROR', `Failed to insert paragraph: ${errorMessage(e)}`);
  }
}

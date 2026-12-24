import fs from 'node:fs/promises';
import {
  DocxDocument,
  SafeDocxError,
  findUniqueSubstringMatch,
  hasHyperlinkTags,
  stripAllInlineTags,
  stripHyperlinkTags,
  isRecognizedBondedInsertionPair,
  collectRunInHeadingIds,
  getParagraphText,
  paragraphHasVisibleContent,
} from '@usejunior/docx-core';
import type { RevisionContext } from '@usejunior/docx-core/revisions';
import { SessionManager, getRevisionContextForSession, type DocxSession } from '../session/manager.js';
import { errorMessage } from '../error_utils.js';
import { err, ok, type ToolResponse } from './types.js';
import { enforceReadPathPolicy } from './path_policy.js';
import { replaceTextError, replaceTextInDocument, stripSearchTags } from './replace_text.js';
import { insertParagraphError, insertParagraphInDocument } from './insert_paragraph.js';
import { resolveSessionForTool } from './session_resolution.js';
import { applySessionEdit } from './ai_revision_guard.js';
import {
  EMPTY_NUMBERED_PARAGRAPH_ERROR_CODE,
  applyEmptyNumberedParagraphPolicy,
  invalidEmptyNumberedParagraphPolicyMessage,
  isNowEmptyNumberedParagraph,
  parseEmptyNumberedParagraphPolicy,
  type EmptyNumberedParagraphPolicy,
} from './empty_numbered_paragraph.js';
import { insertedConstructKeys, type ConventionWarning } from './formatting_convention.js';

const REPLACE_TEXT_FIELDS = new Set([
  'target_paragraph_id',
  'old_string',
  'new_string',
  'instruction',
  'normalize_first',
  'formatting_mode',
  'preserve_references',
]);

const INSERT_PARAGRAPH_FIELDS = new Set([
  'positional_anchor_node_id',
  'new_string',
  'instruction',
  'position',
  'style_source_id',
  'bonded_pair_id',
]);

const SUPPORTED_OPERATIONS = new Set(['replace_text', 'insert_paragraph']);
const LEGACY_ALIASES = new Set(['smart_edit', 'smart_insert']);
const MAX_PLAN_FILE_BYTES = 1 * 1024 * 1024;

type NormalizedOperation = 'replace_text' | 'insert_paragraph';

type NormalizedStep = {
  step_id: string;
  operation: NormalizedOperation;
  fields: Record<string, unknown>;
  resolved_range?: { start: number; end: number };
};

type StepValidation = {
  step_id: string;
  step_index: number;
  valid: boolean;
  errors: string[];
  warnings: string[];
};

type StepRef = {
  plan_id: string;
  plan_index: number;
  step_index: number;
  step_id: string;
};

type Conflict = {
  code: string;
  severity: 'hard';
  message: string;
  paragraph_id?: string;
  step_refs: StepRef[];
  details?: Record<string, unknown>;
};

type ConflictStep = {
  step_id: string;
  operation: NormalizedOperation;
  source_plan_id: string;
  source_plan_index: number;
  source_step_index: number;
  target_paragraph_id?: string;
  positional_anchor_node_id?: string;
  position?: 'BEFORE' | 'AFTER';
  style_source_id?: string;
  bonded_pair_id?: string;
  range?: { start: number; end: number };
};

function normalizeSteps(rawSteps: unknown[]): { steps: NormalizedStep[]; errors: string[] } {
  const steps: NormalizedStep[] = [];
  const errors: string[] = [];

  for (let i = 0; i < rawSteps.length; i++) {
    const raw = rawSteps[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`Step ${i}: not a valid object.`);
      continue;
    }

    const rawObj = raw as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(rawObj, '__proto__')) {
      errors.push(`Step ${i}: __proto__ key is not allowed.`);
      continue;
    }

    const operationRaw = String(rawObj.operation ?? rawObj.op ?? '').trim().toLowerCase();
    if (!operationRaw) {
      errors.push(`Step ${i}: missing operation field.`);
      continue;
    }

    if (LEGACY_ALIASES.has(operationRaw)) {
      errors.push(`Step ${i}: legacy operation '${operationRaw}' is not supported. Use 'replace_text' or 'insert_paragraph'.`);
      continue;
    }

    if (!SUPPORTED_OPERATIONS.has(operationRaw)) {
      errors.push(`Step ${i}: unsupported operation '${operationRaw}'. Use 'replace_text' or 'insert_paragraph'.`);
      continue;
    }

    const operation = operationRaw as NormalizedOperation;
    const stepId = typeof rawObj.step_id === 'string' ? rawObj.step_id.trim() : '';
    if (!stepId) {
      errors.push(`Step ${i}: missing or empty step_id.`);
      continue;
    }

    const knownFields = operation === 'replace_text' ? REPLACE_TEXT_FIELDS : INSERT_PARAGRAPH_FIELDS;
    const fields: Record<string, unknown> = {};
    for (const key of knownFields) {
      if (key in rawObj) fields[key] = rawObj[key];
    }

    steps.push({ step_id: stepId, operation, fields });
  }

  return { steps, errors };
}

function validateSteps(
  steps: NormalizedStep[],
  doc: { getParagraphTextById(id: string): string | null },
): StepValidation[] {
  const results: StepValidation[] = [];

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const validation: StepValidation = {
      step_id: step.step_id,
      step_index: i,
      valid: true,
      errors: [],
      warnings: [],
    };

    if (step.operation === 'replace_text') {
      const { formatting_mode, preserve_references } = step.fields;
      if (formatting_mode !== undefined && formatting_mode !== 'inherit' && formatting_mode !== 'explicit') {
        validation.errors.push('formatting_mode must be inherit or explicit.');
      }
      if (preserve_references !== undefined && typeof preserve_references !== 'boolean') {
        validation.errors.push('preserve_references must be boolean.');
      }
      const targetId = step.fields.target_paragraph_id;
      if (typeof targetId !== 'string' || !targetId.trim()) {
        validation.errors.push('Missing target_paragraph_id.');
      } else {
        const text = doc.getParagraphTextById(targetId);
        if (text === null) {
          validation.errors.push(`target_paragraph_id '${targetId}' not found in the document body. batch_edit does not edit header/footer paragraphs; use replace_text or insert_paragraph for those.`);
        } else {
          const oldStr = step.fields.old_string;
          if (typeof oldStr !== 'string') {
            validation.errors.push('Missing old_string.');
          } else {
            const stripped = stripSearchTags(oldStr);
            const matchResult = findUniqueSubstringMatch(text, stripped);
            if (matchResult.status === 'not_found') {
              validation.errors.push(
                `old_string not found in paragraph '${targetId}'. `
                + `Paragraph text (first 120 chars): "${text.slice(0, 120)}"`,
              );
            } else if (matchResult.status === 'multiple') {
              validation.errors.push(
                `old_string matched ${matchResult.matchCount} times in paragraph '${targetId}' `
                + `(${matchResult.mode} matching). Must be unique.`,
              );
            } else {
              step.resolved_range = { start: matchResult.start, end: matchResult.end };
            }
          }
        }
      }

      if (typeof step.fields.new_string !== 'string') validation.errors.push('Missing new_string.');
      if (typeof step.fields.instruction !== 'string') validation.errors.push('Missing instruction.');
    } else {
      const anchorId = step.fields.positional_anchor_node_id;
      if (typeof anchorId !== 'string' || !anchorId.trim()) {
        validation.errors.push('Missing positional_anchor_node_id.');
      } else {
        const text = doc.getParagraphTextById(anchorId);
        if (text === null) validation.errors.push(`positional_anchor_node_id '${anchorId}' not found in the document body. batch_edit does not edit header/footer paragraphs; use replace_text or insert_paragraph for those.`);
      }

      if (typeof step.fields.new_string !== 'string') validation.errors.push('Missing new_string.');
      if (typeof step.fields.instruction !== 'string') validation.errors.push('Missing instruction.');

      const styleSourceId = step.fields.style_source_id;
      if (typeof styleSourceId === 'string' && styleSourceId.trim()) {
        const text = doc.getParagraphTextById(styleSourceId);
        if (text === null) {
          validation.warnings.push(`style_source_id '${styleSourceId}' not found; will fall back to anchor formatting.`);
        }
      }

      const pos = step.fields.position;
      if (pos !== undefined && pos !== 'BEFORE' && pos !== 'AFTER') {
        validation.errors.push(`Invalid position '${String(pos)}'. Must be 'BEFORE' or 'AFTER'.`);
      }
      const bondedPairId = step.fields.bonded_pair_id;
      if (bondedPairId !== undefined && (typeof bondedPairId !== 'string' || !bondedPairId.trim())) {
        validation.errors.push('bonded_pair_id must be a non-empty string when provided.');
      }
    }

    if (validation.errors.length > 0) validation.valid = false;
    results.push(validation);
  }

  return results;
}

async function loadStepsFromFile(filePath: string): Promise<{ steps: unknown[]; error?: undefined } | { steps?: undefined; error: ToolResponse }> {
  if (!filePath.endsWith('.json')) {
    return { error: err('INVALID_PLAN_FILE', `plan_file_path must have a .json extension: ${filePath}`) };
  }

  const pathCheck = await enforceReadPathPolicy(filePath);
  if (!pathCheck.ok) return { error: pathCheck.response };

  let stat: { size: number };
  try {
    stat = await fs.stat(pathCheck.resolvedPath);
  } catch {
    return { error: err('PLAN_FILE_NOT_FOUND', `Plan file not found: ${filePath}`) };
  }

  if (stat.size > MAX_PLAN_FILE_BYTES) {
    return { error: err('PLAN_FILE_TOO_LARGE', `Plan file exceeds 1MB limit (${stat.size} bytes): ${filePath}`) };
  }

  let content: string;
  try {
    content = await fs.readFile(pathCheck.resolvedPath, 'utf-8');
  } catch (e) {
    return { error: err('PLAN_FILE_READ_ERROR', `Failed to read plan file: ${errorMessage(e)}`) };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (e) {
    return { error: err('PLAN_FILE_PARSE_ERROR', `Failed to parse plan file as JSON: ${errorMessage(e)}`) };
  }

  if (!Array.isArray(parsed)) {
    return { error: err('PLAN_FILE_FORMAT_ERROR', 'Plan file must contain a JSON array of steps.') };
  }

  return { steps: parsed };
}

function stepRef(step: ConflictStep): StepRef {
  return {
    plan_id: step.source_plan_id,
    plan_index: step.source_plan_index,
    step_index: step.source_step_index,
    step_id: step.step_id,
  };
}

function detectDuplicateStepIdConflicts(steps: ConflictStep[]): Conflict[] {
  const byStepId = new Map<string, ConflictStep[]>();
  for (const step of steps) {
    const arr = byStepId.get(step.step_id) ?? [];
    arr.push(step);
    byStepId.set(step.step_id, arr);
  }

  const conflicts: Conflict[] = [];
  for (const [stepId, dupeSteps] of byStepId.entries()) {
    if (dupeSteps.length < 2) continue;
    conflicts.push({
      code: 'DUPLICATE_STEP_ID',
      severity: 'hard',
      message: `Duplicate step_id '${stepId}' detected in batch_edit steps.`,
      step_refs: dupeSteps.map((s) => stepRef(s)),
      details: { duplicate_step_id: stepId },
    });
  }
  return conflicts;
}

function rangesOverlap(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function detectReplaceConflicts(steps: ConflictStep[]): Conflict[] {
  const replaceSteps = steps.filter((s) => s.operation === 'replace_text' && !!s.target_paragraph_id);
  const byParagraph = new Map<string, ConflictStep[]>();
  for (const step of replaceSteps) {
    const paragraphId = step.target_paragraph_id!;
    const arr = byParagraph.get(paragraphId) ?? [];
    arr.push(step);
    byParagraph.set(paragraphId, arr);
  }

  const conflicts: Conflict[] = [];
  for (const [paragraphId, paragraphSteps] of byParagraph.entries()) {
    if (paragraphSteps.length < 2) continue;

    for (let i = 0; i < paragraphSteps.length; i += 1) {
      for (let j = i + 1; j < paragraphSteps.length; j += 1) {
        const a = paragraphSteps[i]!;
        const b = paragraphSteps[j]!;
        if (!a.range || !b.range) continue;
        if (!rangesOverlap(a.range, b.range)) continue;

        conflicts.push({
          code: 'OVERLAPPING_REPLACE_RANGE',
          severity: 'hard',
          message: `replace_text spans overlap in paragraph '${paragraphId}'.`,
          paragraph_id: paragraphId,
          step_refs: [stepRef(a), stepRef(b)],
          details: {
            first_range: a.range,
            second_range: b.range,
          },
        });
      }
    }
  }

  return conflicts;
}

function detectInsertSlotCollisions(steps: ConflictStep[], allowedBondedSlots = new Set<string>()): Conflict[] {
  const insertSteps = steps.filter(
    (s) => s.operation === 'insert_paragraph' && !!s.positional_anchor_node_id && !!s.position,
  );
  const bySlot = new Map<string, ConflictStep[]>();
  for (const step of insertSteps) {
    const slotKey = `${step.positional_anchor_node_id}::${step.position}`;
    const arr = bySlot.get(slotKey) ?? [];
    arr.push(step);
    bySlot.set(slotKey, arr);
  }

  const conflicts: Conflict[] = [];
  for (const [slotKey, slotSteps] of bySlot.entries()) {
    if (slotSteps.length < 2) continue;
    if (slotSteps.length === 2 && allowedBondedSlots.has(slotKey)) continue;
    const anchorId = slotSteps[0]!.positional_anchor_node_id!;
    const position = slotSteps[0]!.position!;
    conflicts.push({
      code: 'INSERT_SLOT_COLLISION',
      severity: 'hard',
      message: `Multiple insert_paragraph steps target the same slot '${slotKey}'.`,
      paragraph_id: anchorId,
      step_refs: slotSteps.map((s) => stepRef(s)),
      details: {
        anchor_paragraph_id: anchorId,
        position,
      },
    });
  }
  return conflicts;
}

function buildConflictView(steps: NormalizedStep[]): ConflictStep[] {
  return steps.map((step, index) => {
    if (step.operation === 'replace_text') {
      return {
        step_id: step.step_id,
        operation: step.operation,
        source_plan_id: 'batch',
        source_plan_index: 0,
        source_step_index: index,
        target_paragraph_id: step.fields.target_paragraph_id as string | undefined,
        range: step.resolved_range,
      };
    }

    return {
      step_id: step.step_id,
      operation: step.operation,
      source_plan_id: 'batch',
      source_plan_index: 0,
      source_step_index: index,
      positional_anchor_node_id: step.fields.positional_anchor_node_id as string | undefined,
      position: (step.fields.position as 'BEFORE' | 'AFTER' | undefined) ?? 'AFTER',
      style_source_id: step.fields.style_source_id as string | undefined,
      bonded_pair_id: step.fields.bonded_pair_id as string | undefined,
    };
  });
}

function recognizedBondedSlots(steps: ConflictStep[], doc: DocxDocument): Set<string> {
  const result = new Set<string>();
  const inserts = steps.filter((step) => step.operation === 'insert_paragraph' && step.bonded_pair_id);
  const groups = new Map<string, ConflictStep[]>();
  for (const step of inserts) groups.set(step.bonded_pair_id!, [...(groups.get(step.bonded_pair_id!) ?? []), step]);
  if (![...groups.values()].some((group) => group.length === 2)) return result;
  const nodes = doc.buildDocumentView({ includeSemanticTags: false, showFormatting: true }).nodes;
  const options = { runInHeadingIds: collectRunInHeadingIds(doc.getParagraphs()) };
  for (const group of groups.values()) {
    if (group.length !== 2 || group.some((step) => !step.style_source_id || !step.positional_anchor_node_id || !step.position)) continue;
    const contexts = group.map((step) => ({
      operationId: step.step_id,
      position: step.position!,
      anchorId: step.positional_anchor_node_id!,
      styleSourceId: step.style_source_id,
    }));
    if (isRecognizedBondedInsertionPair(nodes, contexts, options)) {
      result.add(`${group[0]!.positional_anchor_node_id}::${group[0]!.position}`);
    }
  }
  return result;
}

type EmptyNumberedFinding = { paragraphId: string; stepId: string; beforeText: string };

/**
 * Which step left which paragraph numbered but empty (issue #1047). The batch
 * judges its end state, not each step: a paragraph one step empties and a
 * later step fills again is not reported, and a paragraph stays attributed to
 * the step that emptied it while later steps leave it empty. Only a step that
 * empties a paragraph which had visible content is a culprit, so an empty
 * numbered paragraph the input already had is never reported.
 */
class EmptyNumberedParagraphTracker {
  private readonly culprits = new Map<string, { stepId: string; beforeText: string }>();

  before(doc: DocxDocument, paragraphId: string): { hadContent: boolean; beforeText: string } {
    const p = doc.getParagraphElementById(paragraphId);
    return { hadContent: !!p && paragraphHasVisibleContent(p), beforeText: p ? getParagraphText(p) : '' };
  }

  after(doc: DocxDocument, paragraphId: string, stepId: string, before: { hadContent: boolean; beforeText: string }): void {
    const p = doc.getParagraphElementById(paragraphId);
    if (!p || !isNowEmptyNumberedParagraph(doc, p)) {
      this.culprits.delete(paragraphId);
    } else if (before.hadContent) {
      this.culprits.set(paragraphId, { stepId, beforeText: before.beforeText });
    }
  }

  /** Culprit paragraphs that are still empty numbered paragraphs in `doc`, in the order the steps emptied them. */
  findings(doc: DocxDocument): EmptyNumberedFinding[] {
    const out: EmptyNumberedFinding[] = [];
    for (const [paragraphId, culprit] of this.culprits) {
      const p = doc.getParagraphElementById(paragraphId);
      if (p && isNowEmptyNumberedParagraph(doc, p)) out.push({ paragraphId, ...culprit });
    }
    return out;
  }
}

/** The `warn` message for each finding that is still in the document, with its step and paragraph. */
function describeEmptyNumberedFindings(
  doc: DocxDocument,
  findings: EmptyNumberedFinding[],
): Array<{ step_id: string; paragraph_id: string; message: string }> {
  const described: Array<{ step_id: string; paragraph_id: string; message: string }> = [];
  for (const finding of findings) {
    const paragraph = doc.getParagraphElementById(finding.paragraphId);
    if (!paragraph) continue;
    const outcome = applyEmptyNumberedParagraphPolicy({
      doc,
      paragraphId: finding.paragraphId,
      paragraph,
      hadContentBefore: true,
      beforeText: finding.beforeText,
      policy: 'warn',
      ctx: undefined,
    });
    if (outcome.kind !== 'none') described.push({ step_id: finding.stepId, paragraph_id: finding.paragraphId, message: outcome.message });
  }
  return described;
}

/** The findings as batch_edit `{ step_id, warning }` entries (`warn`, or any policy after a partial failure). */
function emptyNumberedWarnings(doc: DocxDocument, findings: EmptyNumberedFinding[]): Array<{ step_id: string; warning: string }> {
  return describeEmptyNumberedFindings(doc, findings).map((d) => ({ step_id: d.step_id, warning: d.message }));
}

function emptyNumberedBatchError(
  doc: DocxDocument,
  findings: EmptyNumberedFinding[],
): { message: string; findings: Array<{ step_id: string; paragraph_id: string; message: string }> } {
  const detailed = describeEmptyNumberedFindings(doc, findings);
  const steps = [...new Set(detailed.map((d) => `'${d.step_id}'`))].join(', ');
  return {
    message: `The batch would leave ${detailed.length} empty numbered paragraph(s) (step(s) ${steps}) and on_empty_numbered_paragraph is "error".`,
    findings: detailed,
  };
}

type StepResult = { step_id: string; success: boolean; result?: Record<string, unknown> };

/** What running a batch's steps did to the document they ran on. */
type BatchRun = {
  completedStepIds: string[];
  stepResults: StepResult[];
  /** Steps that changed the document, counted as edits. */
  editsMade: number;
  failed?: { stepId: string; index: number; message: string };
  emptyNumbered: EmptyNumberedFinding[];
  emptyNumberedWarnings: Array<{ step_id: string; warning: string }>;
};

/** Run one step with its tool's own code; batch_edit has no replace or insert logic of its own (#1478). */
function runStep(doc: DocxDocument, step: NormalizedStep, ctx: RevisionContext | undefined): ToolResponse {
  try {
    if (step.operation === 'replace_text') {
      return replaceTextInDocument(doc, {
        target_paragraph_id: step.fields.target_paragraph_id as string,
        old_string: step.fields.old_string as string,
        new_string: step.fields.new_string as string,
        instruction: step.fields.instruction as string,
        normalize_first: step.fields.normalize_first as boolean | undefined,
        formatting_mode: step.fields.formatting_mode as 'inherit' | 'explicit' | undefined,
        preserve_references: step.fields.preserve_references as boolean | undefined,
      }, ctx);
    }
    return insertParagraphInDocument(doc, {
      positional_anchor_node_id: step.fields.positional_anchor_node_id as string,
      new_string: step.fields.new_string as string,
      instruction: step.fields.instruction as string,
      position: step.fields.position as string | undefined,
      style_source_id: step.fields.style_source_id as string | undefined,
    }, ctx);
  } catch (e: unknown) {
    // A step refused for a data-bound control refuses the whole batch (#1810).
    if (!(e instanceof SafeDocxError) || e.code !== 'DATA_BOUND_CONTENT_CONTROL') throw e;
    throw new SafeDocxError(e.code, `Step '${step.step_id}': ${e.message} No step was applied.`, e.hint);
  }
}

/** Run every step in order. Throws at the first that does not apply, for a batch that is applied whole or not at all. */
function runSteps(
  doc: DocxDocument,
  steps: NormalizedStep[],
  ctx: RevisionContext | undefined,
  policy: EmptyNumberedParagraphPolicy,
): BatchRun {
  const batch = new BatchRunner(policy);
  for (const step of steps) {
    const response = batch.run(doc, step, ctx);
    if (!response.success) throw new Error(`${response.error.code}: ${response.error.message}`);
  }
  return batch.finish(doc, ctx);
}

/**
 * Run the steps of a batch that keeps the steps before a failed one. Each step
 * works on a copy that is kept only when the step applies, so a step that
 * fails half way leaves nothing behind.
 */
function runStepsUntilFailure(
  session: DocxSession,
  steps: NormalizedStep[],
  ctx: RevisionContext | undefined,
  policy: EmptyNumberedParagraphPolicy,
): BatchRun {
  const batch = new BatchRunner(policy);
  for (const [index, step] of steps.entries()) {
    const next = session.doc.fork();
    let response: ToolResponse;
    try {
      response = batch.run(next, step, ctx);
    } catch (e: unknown) {
      if (e instanceof SafeDocxError && e.code === 'DATA_BOUND_CONTENT_CONTROL') throw e;
      response = step.operation === 'replace_text' ? replaceTextError(e) : insertParagraphError(e);
    }
    if (!response.success) return batch.fail(session.doc, step, index, response);
    session.doc = next;
  }
  return batch.finish(session.doc, ctx);
}

/** Collects what the steps of one run did. */
class BatchRunner {
  private readonly completedStepIds: string[] = [];
  private readonly stepResults: StepResult[] = [];
  private readonly tracker = new EmptyNumberedParagraphTracker();
  private editsMade = 0;

  constructor(private readonly policy: EmptyNumberedParagraphPolicy) {}

  run(doc: DocxDocument, step: NormalizedStep, ctx: RevisionContext | undefined): ToolResponse {
    const paragraphId = step.operation === 'replace_text' ? step.fields.target_paragraph_id as string : null;
    const before = paragraphId === null ? null : this.tracker.before(doc, paragraphId);
    const version = doc.getMutationVersion();
    const response = runStep(doc, step, ctx);
    if (!response.success) return response;
    if (paragraphId !== null && before) this.tracker.after(doc, paragraphId, step.step_id, before);
    if (doc.getMutationVersion() !== version) this.editsMade += 1;
    this.completedStepIds.push(step.step_id);
    this.stepResults.push({ step_id: step.step_id, success: true, result: { ...response, edit_count: this.editsMade } });
    return response;
  }

  /**
   * Judge the end state. Under `remove_paragraph` the paragraphs left empty
   * are removed here, after every step has run, so that every step's
   * paragraph-id anchors resolve against the paragraphs the caller validated:
   * a later step can still target, or insert next to, a paragraph an earlier
   * step emptied, and a paragraph a later step fills again is not removed.
   */
  finish(doc: DocxDocument, ctx: RevisionContext | undefined): BatchRun {
    const emptyNumbered = this.policy === 'ignore' ? [] : this.tracker.findings(doc);
    let warnings: BatchRun['emptyNumberedWarnings'] = [];
    if (this.policy === 'warn') warnings = emptyNumberedWarnings(doc, emptyNumbered);
    if (this.policy === 'remove_paragraph') {
      warnings = applyBatchEndRemovals(doc, emptyNumbered, ctx);
      if (warnings.length > 0) this.editsMade += 1;
    }
    return this.result(emptyNumbered, warnings);
  }

  /** The batch did not finish: nothing is removed at its end, and the caller is told what the completed steps left. */
  fail(doc: DocxDocument, step: NormalizedStep, index: number, response: Extract<ToolResponse, { success: false }>): BatchRun {
    this.stepResults.push({ step_id: step.step_id, success: false, result: response });
    const emptyNumbered = this.policy === 'ignore' ? [] : this.tracker.findings(doc);
    return {
      ...this.result(emptyNumbered, emptyNumberedWarnings(doc, emptyNumbered)),
      failed: { stepId: step.step_id, index, message: response.error.message },
    };
  }

  private result(emptyNumbered: EmptyNumberedFinding[], warnings: BatchRun['emptyNumberedWarnings']): BatchRun {
    return {
      completedStepIds: this.completedStepIds,
      stepResults: this.stepResults,
      editsMade: this.editsMade,
      emptyNumbered,
      emptyNumberedWarnings: warnings,
    };
  }
}

/** Remove the paragraphs the batch left numbered but empty. Each outcome is reported against the step that emptied the paragraph. */
function applyBatchEndRemovals(
  doc: DocxDocument,
  findings: EmptyNumberedFinding[],
  ctx: RevisionContext | undefined,
): Array<{ step_id: string; warning: string }> {
  const messages: Array<{ step_id: string; warning: string }> = [];
  for (const finding of findings) {
    const paragraph = doc.getParagraphElementById(finding.paragraphId);
    if (!paragraph) continue;
    const outcome = applyEmptyNumberedParagraphPolicy({
      doc: doc,
      paragraphId: finding.paragraphId,
      paragraph,
      hadContentBefore: true,
      beforeText: finding.beforeText,
      policy: 'remove_paragraph',
      ctx,
    });
    if (outcome.kind !== 'none') messages.push({ step_id: finding.stepId, warning: outcome.message });
  }
  return messages;
}

/**
 * Every step's inserted text, joined. The batch is checked once for the whole
 * sequence, so the formatting-convention gate (#687) sees the sequence's
 * inserted text as a unit; the newline join keeps one step's tail from fusing
 * with the next step's head into a construct neither step contains.
 */
function collectInsertedText(steps: NormalizedStep[]): string {
  return steps
    .map(gateInsertedText)
    .join('\n');
}

/**
 * A step's inserted text as the standalone tools hand it to the convention
 * gate: hyperlink tags stripped, then every inline formatting tag (#687, #1478).
 */
function gateInsertedText(step: NormalizedStep): string {
  const text = step.fields.new_string;
  if (typeof text !== 'string') return '';
  const newString = step.fields.formatting_mode === 'explicit' ? text.replace(/<\/?strike>/g, '') : text;
  return stripAllInlineTags(hasHyperlinkTags(newString) ? stripHyperlinkTags(newString) : newString);
}

/**
 * Attribute each convention warning to the step whose inserted text carries
 * that construct. The check runs once for the whole sequence, so the step
 * is not otherwise recoverable — and batch_edit's `warnings` channel is
 * per-step `{ step_id, warning }` entries, so an unattributed warning has
 * nowhere to go. A warning that matches no step (possible only if a step's
 * text and the document disagree) falls back to the first step rather than
 * being dropped.
 */
function attributeConventionWarnings(
  steps: NormalizedStep[],
  warnings: ConventionWarning[],
): Array<{ step_id: string; warning: string }> {
  if (warnings.length === 0) return [];
  const byStep = steps.map((step) => ({
    stepId: step.step_id,
    keys: insertedConstructKeys(
      gateInsertedText(step),
    ),
  }));
  const normalize = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase();

  return warnings.map((warning) => {
    const term = normalize(warning.term);
    const owner = byStep.find((entry) => entry.keys.get(warning.construct)?.has(term));
    return { step_id: owner?.stepId ?? byStep[0]?.stepId ?? '', warning: warning.message };
  });
}

/** Apply the batch to an unpublished copy of the session. A batch whose refusal is returned here changes nothing. */
async function applyBatch(
  manager: SessionManager,
  session: DocxSession,
  steps: NormalizedStep[],
  emptyNumberedPolicy: EmptyNumberedParagraphPolicy,
  stepMetadata: Record<string, unknown>,
): Promise<{ refused: ToolResponse } | { refused: null; response: ToolResponse; editsMade: number }> {
  const validations = validateSteps(steps, session.doc);
  const overallValid = validations.every((v) => v.valid);
  if (!overallValid) {
    return { refused: {
      success: false,
      error: {
        code: 'VALIDATION_FAILED',
        message: `Batch validation failed: ${validations.filter((v) => !v.valid).length} of ${steps.length} step(s) have errors.`,
        hint: 'Fix the reported errors and resubmit.',
      },
      overall_valid: false,
      steps: validations,
    } };
  }

  const allWarnings: Array<{ step_id: string; warning: string }> = validations.flatMap((v) =>
    v.warnings.map((w) => ({ step_id: v.step_id, warning: w })),
  );
  const conflictSteps = buildConflictView(steps);
  const conflicts = [
    ...detectDuplicateStepIdConflicts(conflictSteps),
    ...detectReplaceConflicts(conflictSteps),
    ...detectInsertSlotCollisions(conflictSteps, recognizedBondedSlots(conflictSteps, session.doc)),
  ];
  if (conflicts.length > 0) {
    return { refused: {
      success: false,
      error: {
        code: 'BATCH_CONFLICT',
        message: `Detected ${conflicts.length} hard conflict(s) in batch_edit steps.`,
        hint: 'Resolve reported conflicts and resubmit the batch.',
      },
      has_conflicts: true,
      conflict_count: conflicts.length,
      conflicts,
    } };
  }

  const ctx = await getRevisionContextForSession(session);
  // Without an AI author nothing is checked, and the steps before a failed one
  // are kept unless the caller asked for something only a whole batch can give.
  const wholeOrNothing = !!session.aiAuthor || emptyNumberedPolicy === 'error'
    || steps.some((step) => step.fields.preserve_references);
  let run: BatchRun;
  if (wholeOrNothing) {
    const checked = await applySessionEdit(
      session,
      ctx,
      (doc, activeCtx) => runSteps(doc, steps, activeCtx, emptyNumberedPolicy),
      undefined,
      { insertedText: collectInsertedText(steps) },
    );
    if (checked.blocked) return { refused: checked.blocked };
    // Structured form only: `checked.warnings` carries the same convention
    // findings as flat strings, and reading both would report each twice.
    allWarnings.push(...attributeConventionWarnings(steps, checked.conventionWarnings));
    run = checked.result;
  } else {
    run = runStepsUntilFailure(session, steps, ctx, emptyNumberedPolicy);
  }

  if (emptyNumberedPolicy === 'error' && run.emptyNumbered.length > 0) {
    const refusal = emptyNumberedBatchError(session.doc, run.emptyNumbered);
    return { refused: {
      success: false,
      error: {
        code: EMPTY_NUMBERED_PARAGRAPH_ERROR_CODE,
        message: `${refusal.message} No step was applied.`,
        hint: 'Delete each whole list item (its complete text with an empty new_string), keep some text in it, or choose another on_empty_numbered_paragraph policy.',
      },
      empty_numbered_paragraphs: refusal.findings,
    } };
  }

  const filePath = manager.normalizePath(session.originalPath);
  // Each step reports the session as its own tool call would have found it.
  const reused = stepMetadata.reused_session_context as Record<string, unknown> | undefined;
  let editsBefore = 0;
  const stepResults = run.stepResults.map((step) => {
    if (!step.success) return step;
    const context = reused && {
      ...reused, edit_count: session.editCount + editsBefore, edit_revision: session.editRevision + editsBefore,
    };
    editsBefore = step.result!.edit_count as number;
    return { ...step, result: {
      ...step.result,
      file_path: filePath,
      edit_count: session.editCount + editsBefore,
      ...stepMetadata,
      ...(context ? { reused_session_context: context } : {}),
    } };
  });
  for (const { step_id, result } of stepResults) {
    const warnings = (result as { warnings?: unknown } | undefined)?.warnings;
    if (Array.isArray(warnings)) allWarnings.push(...warnings.map((warning: string) => ({ step_id, warning })));
  }
  allWarnings.push(...run.emptyNumberedWarnings);
  const report = {
    file_path: filePath,
    completed_count: run.completedStepIds.length,
    completed_step_ids: run.completedStepIds,
    step_results: stepResults,
    ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
  };
  if (!run.failed) {
    return { refused: null, editsMade: run.editsMade, response: ok({ ...report, edit_count: session.editCount + run.editsMade }) };
  }

  const { stepId, index, message } = run.failed;
  const stepError = (run.stepResults.at(-1)!.result as { error: { code: string; message: string; hint?: string } }).error;
  const preserveStructuralError = stepError.code === 'UNSAFE_CONTAINER_BOUNDARY' || stepError.code === 'UNSUPPORTED_EDIT';
  return { refused: null, editsMade: run.editsMade, response: {
    success: false,
    error: {
      code: preserveStructuralError ? stepError.code : 'BATCH_PARTIAL_FAILURE',
      message: `Batch execution stopped at step '${stepId}' (index ${index})${preserveStructuralError ? `: ${stepError.message}` : '.'}`,
      hint: (preserveStructuralError ? stepError.hint : undefined) ??
        'Completed steps have already been applied. Reapply to original DOCX if rollback is needed.',
    },
    ...report,
    failed_step_id: stepId,
    failed_step_index: index,
    failed_step_error: message,
  } };
}

export async function batchEdit(
  manager: SessionManager,
  params: {
    file_path?: string;
    steps?: unknown[];
    plan_file_path?: string;
    on_empty_numbered_paragraph?: string;
  },
): Promise<ToolResponse> {
  try {
    const emptyNumberedPolicy: EmptyNumberedParagraphPolicy | null = parseEmptyNumberedParagraphPolicy(params.on_empty_numbered_paragraph);
    if (!emptyNumberedPolicy) {
      return err('INVALID_PARAMS', invalidEmptyNumberedParagraphPolicyMessage(params.on_empty_numbered_paragraph));
    }
    if (params.steps !== undefined && params.plan_file_path) {
      return err('INVALID_PARAMS', 'Cannot provide both steps and plan_file_path. Use one or the other.');
    }

    if (params.steps === undefined && !params.plan_file_path) {
      return err('INVALID_PARAMS', 'Must provide either steps (JSON array) or plan_file_path.');
    }

    let rawSteps: unknown[];
    if (params.plan_file_path) {
      const loaded = await loadStepsFromFile(params.plan_file_path);
      if (loaded.error) return loaded.error;
      rawSteps = loaded.steps;
    } else if (Array.isArray(params.steps)) {
      rawSteps = params.steps;
    } else {
      return err('INVALID_PARAMS', 'steps must be a JSON array.');
    }

    const { steps, errors: normErrors } = normalizeSteps(rawSteps);
    if (normErrors.length > 0) {
      return err(
        'NORMALIZATION_ERROR',
        `Step normalization failed with ${normErrors.length} error(s): ${normErrors.join('; ')}`,
      );
    }

    if (steps.length === 0) return err('EMPTY_BATCH', 'Batch contains no valid steps.');

    const resolved = await resolveSessionForTool(manager, params, { toolName: 'batch_edit' });
    if (!resolved.ok) return resolved.response;
    // Each step's result carries what its own tool call would report about the
    // session, which by then is open.
    const forSteps = await resolveSessionForTool(manager, params, { toolName: 'batch_edit' });
    if (!forSteps.ok) return forSteps.response;

    // One mutation for the whole batch: validation and every step see one
    // document, and a refused batch leaves the session untouched even when
    // other edits arrive meanwhile (#1549).
    let editsMade = 0;
    let response: ToolResponse | undefined;
    const published = await manager.mutateSession(resolved.session, async (session) => {
      const batch = await applyBatch(manager, session, steps, emptyNumberedPolicy, forSteps.metadata);
      if (batch.refused) return batch.refused;
      ({ response, editsMade } = batch);
      return ok();
    }, () => Math.max(editsMade, 1));
    // A batch that stopped part way keeps its completed steps but reports a failure.
    if (!published.success) return published;
    // A batch that leaves the document as it was is not counted as an edit.
    if ('edit_count' in response!) response.edit_count = resolved.session.editCount;
    return response!;
  } catch (e: unknown) {
    if (e instanceof SafeDocxError) {
      return err(e.code, e.message, e.hint);
    }
    return err('BATCH_EDIT_ERROR', `Failed to apply batch edit: ${errorMessage(e)}`);
  }
}

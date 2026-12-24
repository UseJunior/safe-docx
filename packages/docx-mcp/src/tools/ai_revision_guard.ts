import {
  DocxDocument,
  applyCheckedEdit,
  RevisionFidelityViolation,
  type CheckedEdit,
  type DocumentEdit,
  type AiRevisionDiagnostic,
  type AiRevisionValidationTouchedContext,
} from '@usejunior/docx-core';
import type { RevisionContext } from '@usejunior/docx-core/revisions';
import { type DocxSession } from '../session/manager.js';
import { checkFormattingConvention, type ConventionWarning } from './formatting_convention.js';
import { err, type ToolResponse } from './types.js';

export function aiRevisionValidationFailure(
  diagnostics: { errors: AiRevisionDiagnostic[]; warnings: AiRevisionDiagnostic[] },
): ToolResponse {
  return {
    ...err(
      'AI_REVISION_VALIDATION_FAILED',
      'The requested edit would produce invalid AI-authored tracked-change markup.',
      'Repair the emitted revision markup before applying this edit.',
    ),
    diagnostics,
  };
}

/**
 * Stable fingerprint for one diagnostic, used to recognize the same finding
 * across two validation passes of the same session document.
 */
export function aiRevisionDiagnosticKey(d: AiRevisionDiagnostic): string {
  return [d.code, d.part ?? '', d.element ?? '', d.id ?? '', d.author ?? '', d.message].join('|');
}

/**
 * Multiset of diagnostic fingerprints. Counts matter: structural diagnostics
 * (field-structure, package invariants) carry no per-instance location, so a
 * plain Set would let N newly-introduced instances hide behind one
 * pre-existing instance of the same finding.
 */
export function diagnosticCountMap(diagnostics: AiRevisionDiagnostic[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const d of diagnostics) {
    const key = aiRevisionDiagnosticKey(d);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Splits errors into those exceeding the pre-existing count for their
 * fingerprint (introduced — must fail) and those covered by it (demoted to
 * warnings). Consumes counts so duplicates beyond the baseline count fail.
 */
export function splitIntroducedDiagnostics(
  errors: AiRevisionDiagnostic[],
  preExisting: Map<string, number>,
): { introduced: AiRevisionDiagnostic[]; demoted: AiRevisionDiagnostic[] } {
  const remaining = new Map(preExisting);
  const introduced: AiRevisionDiagnostic[] = [];
  const demoted: AiRevisionDiagnostic[] = [];
  for (const e of errors) {
    const key = aiRevisionDiagnosticKey(e);
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      remaining.set(key, count - 1);
      demoted.push({ ...e, severity: 'warning' as const });
    } else {
      introduced.push(e);
    }
  }
  return { introduced, demoted };
}

/**
 * Renders one non-blocking diagnostic as a plain string, matching the
 * plain-string `warnings` channels tool success responses already use
 * (format_layout and read_file expose `warnings` as human-readable strings;
 * batch_edit wraps the same human-readable strings with step metadata as
 * `{ step_id, warning }` entries). Location fields are appended when present
 * so an agent can act on the warning without re-running validation.
 */
export function formatAiRevisionWarning(d: AiRevisionDiagnostic): string {
  const location = [
    d.part,
    d.element,
    d.id ? `id=${d.id}` : undefined,
    d.author ? `author=${d.author}` : undefined,
  ]
    .filter((x): x is string => Boolean(x))
    .join(', ');
  return location ? `${d.code}: ${d.message} (${location})` : `${d.code}: ${d.message}`;
}

/**
 * Outcome of {@link applySessionEdit}.
 *
 * When `blocked` is set the edit was refused, the session document is
 * unchanged and the caller returns that response, which carries the full
 * diagnostics. Otherwise `result` is what the edit returned, and `warnings`
 * carries the non-blocking diagnostics (issue #686) and the
 * formatting-convention findings (issue #687); callers surface them on their
 * success response as an optional `warnings?: string[]` field.
 *
 * `conventionWarnings` is the *same* findings as the convention entries in
 * `warnings`, in structured form. A caller renders `warnings` and ignores
 * this, or (like batch_edit, which must attribute a finding back to the step
 * that produced it) reads this and ignores those. Reading both double-reports.
 */
export type SessionEditOutcome<T> =
  | { blocked: ToolResponse }
  | { blocked: null; result: T; warnings: string[]; conventionWarnings: ConventionWarning[] };

const sessionBaselineDiagnostics = new WeakMap<DocxSession, Promise<Map<string, number>>>();

/**
 * Error-fingerprint counts already present in the originally-loaded file.
 * Documents arrive from the wild with anomalies (unbalanced fields, odd
 * foreign markup) that no AI operation introduced; those must never
 * hard-fail a write or save.
 */
export function getAiRevisionBaseline(session: DocxSession): Promise<Map<string, number>> {
  let promise = sessionBaselineDiagnostics.get(session);
  if (!promise) {
    promise = (async () => {
      const originalDoc = await DocxDocument.load(session.originalBuffer);
      const validation = await originalDoc.validateAiRevisions(session.aiAuthor ?? '');
      return diagnosticCountMap(validation.errors);
    })();
    sessionBaselineDiagnostics.set(session, promise);
  }
  return promise;
}

/** What the caller wants computed or left out while its edit is checked. */
export type SessionEditOptions = {
  /**
   * The text the edit adds. Supplying it opts the edit into the
   * formatting-convention check (#687), which is skipped outright when the
   * text carries no construct the check knows about.
   */
  insertedText?: string;
  /** A package operation explicitly reports its header/footer writes as untracked. */
  untrackedStoryBindings?: boolean;
  /** A comment deletion reports the range markers it removes as untracked. */
  untrackedCommentRanges?: boolean;
};

/**
 * The parts and ids an edit touched, or a function that derives them from the
 * edited document. Use the function form when the part names come from the
 * document (#1704): a part the edit creates has its name only afterwards.
 */
export type SessionEditTouched =
  | AiRevisionValidationTouchedContext
  | ((edited: DocxDocument) => AiRevisionValidationTouchedContext);

/**
 * Apply an edit to the session document. In a session with an AI author the
 * edit is tracked and checked (`applyCheckedEdit` in docx-core), its markup is
 * validated, and the copy that passed becomes `session.doc`. Read the document
 * through `session.doc` afterwards: a reference taken before is the old one.
 *
 * The edit runs twice, tracked and then plain, so it must report through its
 * return value; anything it writes elsewhere is overwritten by the second run.
 *
 * Without an AI author the edit is applied as it is. Explicit contexts
 * supplied by the legacy TypeScript helper API retain that policy.
 */
export async function applySessionEdit<T>(
  session: DocxSession,
  ctx: RevisionContext | undefined,
  edit: DocumentEdit<T>,
  touchedInput?: SessionEditTouched,
  options: SessionEditOptions = {},
): Promise<SessionEditOutcome<T>> {
  const aiAuthor = session.aiAuthor;
  if (!aiAuthor || !ctx) {
    return { blocked: null, result: await edit(session.doc, ctx), warnings: [], conventionWarnings: [] };
  }

  const before = session.doc;
  let checked: CheckedEdit<T>;
  try {
    checked = await applyCheckedEdit(before, ctx, edit, {
      enabled: process.env.SAFE_DOCX_REVISION_FIDELITY !== '0',
      // set_header_footer reports story creation, retargeting and rewrites
      // separately because those package mutations have no revision encoding.
      storyPaths: options.untrackedStoryBindings ? [] : undefined,
      untrackedCommentRanges: options.untrackedCommentRanges,
    });
  } catch (error) {
    if (!(error instanceof RevisionFidelityViolation)) throw error;
    return { blocked: { ...err(error.code, error.message), diagnostics: error.failures } };
  }

  // The same touched parts scope the pre-edit check below, so a pre-existing
  // finding in a touched part is recognized as pre-existing.
  const touched = typeof touchedInput === 'function' ? touchedInput(checked.doc) : touchedInput;
  const validation = await checked.doc.validateAiRevisions(aiAuthor, touched);

  // AI-attributed errors always fail. Unattributable errors (field structure,
  // package invariants — no w:author to classify by) fail only when this
  // edit introduced them: documents arrive from the wild with anomalies no AI
  // operation created, and those must not brick every write.
  const attributed = validation.errors.filter((e) => e.author === aiAuthor);
  let introduced = validation.errors.filter((e) => e.author !== aiAuthor);
  let demoted: AiRevisionDiagnostic[] = [];
  if (introduced.length > 0) {
    const preEdit = await before.validateAiRevisions(aiAuthor, touched);
    ({ introduced, demoted } = splitIntroducedDiagnostics(introduced, diagnosticCountMap(preEdit.errors)));
  }
  // Demoted diagnostics do not block the write but they are still findings.
  const warnings = [...validation.warnings, ...demoted];
  if (attributed.length + introduced.length > 0) {
    return { blocked: aiRevisionValidationFailure({ errors: [...attributed, ...introduced], warnings }) };
  }

  const conventionWarnings = options.insertedText
    ? checkFormattingConvention(checked.doc, { insertedText: options.insertedText, aiAuthor, baselineDoc: before })
    : [];
  session.doc = checked.doc;
  return {
    blocked: null,
    result: checked.result,
    warnings: [...warnings.map(formatAiRevisionWarning), ...conventionWarnings.map((w) => w.message)],
    conventionWarnings,
  };
}

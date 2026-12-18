import { CreationValidationError, DocxMarkdocError } from '../errors.js';
import type { ValidationIssue } from '../types.js';

/**
 * Collecting a creation source's errors so one run reports them all (#1746).
 *
 * The creation checks throw a `DocxMarkdocError` at the first problem they
 * see. A collector runs each independent check (one block, one list item, one
 * table cell, one frontmatter line, one cross-reference, one document-wide
 * rule) on its own: an error the check throws is recorded and the next check
 * runs. Within one check the first error still ends it, so a later step that
 * depends on an earlier one never reports a consequence of the first error.
 * Where an error leaves nothing reliable for later checks to read, the code
 * that knows it records which checks did not run (`notRun`) instead of
 * running them on a guess.
 */

/** Each `creationError`'s message without its ` (line N)` suffix, and its line. */
const issueOf = new WeakMap<DocxMarkdocError, ValidationIssue>();

/** Make a creation error: its message ends ` (line N)` when there is a line, and its details hold the line, as always. */
export function makeCreationError(code: string, message: string, line: number | undefined): DocxMarkdocError {
  const error = new DocxMarkdocError(code, line === undefined ? message : `${message} (line ${line})`, line === undefined ? undefined : { line });
  issueOf.set(error, { code, message, ...(line === undefined ? {} : { line }) });
  return error;
}

/** The code reported for each check that could not run. */
export const CHECKS_NOT_RUN = 'CREATION_CHECKS_NOT_RUN';

type Found = { error: DocxMarkdocError; issue: ValidationIssue; at: number };

export class CreationErrorCollector {
  private readonly found: Found[] = [];
  private readonly skipped: ValidationIssue[] = [];

  /** Whether any error has been recorded. */
  get failed(): boolean {
    return this.found.length > 0;
  }

  /** How many errors have been recorded so far. */
  get count(): number {
    return this.found.length;
  }

  /**
   * Record `error`. `sortLine` places an error that names no line (a
   * frontmatter value, say) at the line it sits on; without either it sorts
   * last. An error that already lists several issues adds each of them.
   */
  add(error: DocxMarkdocError, sortLine?: number): void {
    if (error instanceof CreationValidationError) {
      for (const issue of error.issues) this.found.push({ error, issue, at: issue.line ?? sortLine ?? Number.POSITIVE_INFINITY });
      for (const skipped of error.notRun) this.notRun(skipped.message);
      return;
    }
    const issue = issueOf.get(error) ?? { code: error.code, message: error.message };
    this.found.push({ error, issue, at: issue.line ?? sortLine ?? Number.POSITIVE_INFINITY });
  }

  /**
   * Run one independent check. A `DocxMarkdocError` it throws is recorded
   * and false returned; any other exception propagates. Returns true when the
   * check passed.
   */
  check(run: () => void, sortLine?: number): boolean {
    try {
      run();
      return true;
    } catch (error) {
      if (!(error instanceof DocxMarkdocError)) throw error;
      this.add(error, sortLine);
      return false;
    }
  }

  /** Run one independent check that yields a value: the value, or undefined after recording its error. */
  attempt<T>(run: () => T, sortLine?: number): T | undefined {
    let value: T | undefined;
    return this.check(() => { value = run(); }, sortLine) ? value : undefined;
  }

  /** Say that a check could not run, once per message. */
  notRun(message: string): void {
    if (!this.skipped.some((entry) => entry.message === message)) this.skipped.push({ code: CHECKS_NOT_RUN, message });
  }

  /**
   * Throw every recorded error as one {@link CreationValidationError}: the
   * issues in source order (a stable sort, so errors on one line keep the
   * order they were found in), an identical issue reported once, and the
   * first error found as its code, message and details.
   */
  throwIfFailed(originalLines?: ReadonlyMap<number, number>, authored: readonly DocxMarkdocError[] = []): void {
    if (!this.failed) return;
    const seen = new Set<string>();
    const issues: ValidationIssue[] = [];
    // Marker diagnostics already name authored lines. Map grid errors before
    // sorting and deduplication so a marker and its next row stay distinct.
    const authoredErrors = new Set(authored);
    const mapped = this.found.map(entry => {
      const { error, issue } = entry;
      const line = issue.line === undefined || authoredErrors.has(error) ? undefined : originalLines?.get(issue.line);
      return line === undefined ? entry : {
        error: makeCreationError(issue.code, issue.message, line), issue: { ...issue, line }, at: line,
      };
    });
    for (const { issue } of [...mapped].sort((a, b) => a.at - b.at)) {
      const key = JSON.stringify([issue.code, issue.message, issue.line ?? null]);
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push(issue);
    }
    const first = mapped[0]!.error;
    throw new CreationValidationError(first, issues, [...this.skipped]);
  }
}

/** The collector of the run in progress, while one is; checks run outside a run throw at once, as before. */
let active: CreationErrorCollector | undefined;

/** Run `body` with `collector` receiving what {@link independently} records, restoring the previous one after. */
export function withCollector<T>(collector: CreationErrorCollector, body: () => T): T {
  const previous = active;
  active = collector;
  try {
    return body();
  } finally {
    active = previous;
  }
}

/**
 * Run one independent check: inside a collecting run, an error it throws is
 * recorded and the caller goes on with the next check; outside one it
 * propagates, as it always did. Returns true when the check passed.
 */
export function independently(run: () => void, sortLine?: number): boolean {
  if (!active) {
    run();
    return true;
  }
  return active.check(run, sortLine);
}

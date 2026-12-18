import type { ValidationIssue } from './types.js';

export class DocxMarkdocError extends Error {
  readonly code: string;
  readonly issues?: ValidationIssue[];
  readonly details?: unknown;

  /**
   * `issues`, when given, lists every problem the error reports (the CLI
   * prints one line per entry); otherwise an array `details` is taken as the
   * issues, as before.
   */
  constructor(code: string, message: string, details?: unknown, issues?: ValidationIssue[]) {
    super(message);
    this.name = 'DocxMarkdocError';
    this.code = code;
    this.details = details;
    this.issues = issues ?? (Array.isArray(details) ? details as ValidationIssue[] : undefined);
  }
}

/**
 * Every error a creation source's checks found in one run (#1746), so an
 * author fixes them all before running again. `issues` lists each one in
 * source order, its message without the ` (line N)` suffix and its line
 * apart; errors without a line (most frontmatter values) sort by the line they
 * sit on, and document-wide ones last. `code`, `message` and `details` are the
 * first error the checks found, exactly as a run that stopped there would have
 * thrown it, so callers that read only those see what they always did.
 * `notRun` names checks that could not run because an earlier error left
 * nothing reliable to check (a Markdoc parse error, notes to draft that could
 * not be resolved, a frontmatter value they depend on), so a clean rerun may
 * still find more; the CLI prints each as a `NOTE <code>: <message>` line
 * after the errors.
 */
export class CreationValidationError extends DocxMarkdocError {
  declare readonly issues: ValidationIssue[];
  readonly notRun: ValidationIssue[];

  constructor(first: DocxMarkdocError, issues: ValidationIssue[], notRun: ValidationIssue[] = []) {
    super(first.code, first.message, first.details, issues);
    this.name = 'CreationValidationError';
    this.notRun = notRun;
  }
}

/**
 * A command line the CLI cannot run: an unknown command or option, a missing
 * or extra argument, or flags that cannot be combined. The CLI prints it as
 * one `ERROR CLI_USAGE: …` line that names the command's `--help`, never as a
 * stack trace. `command` is the subcommand whose help applies, when known.
 */
export class CliUsageError extends DocxMarkdocError {
  command?: string;

  constructor(message: string, command?: string) {
    super('CLI_USAGE', message);
    this.name = 'CliUsageError';
    if (command !== undefined) this.command = command;
  }
}

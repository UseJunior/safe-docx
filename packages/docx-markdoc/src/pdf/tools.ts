import { existsSync } from 'node:fs';
import { runWithLimit } from './run-with-limit.js';

/** `signal` is set when the process was killed by a signal (for example at the time limit). */
export type PdfToolResult = { code: number; stdout: string; stderr: string; signal?: string };

/** The two external tools a plain PDF render needs, injectable for tests. */
export type PdfRenderTools = {
  resolve(name: 'soffice' | 'pdftotext'): string | null;
  run(command: string, args: string[]): Promise<PdfToolResult>;
};

/**
 * Locate LibreOffice and pdftotext in their usual install paths
 * (`SAFE_DOCX_SOFFICE_BIN` overrides soffice) and run them with a 60-second
 * time limit and a 16 MiB output buffer.
 */
export function defaultPdfRenderTools(): PdfRenderTools {
  const candidates: Record<'soffice' | 'pdftotext', string[]> = {
    soffice: [process.env.SAFE_DOCX_SOFFICE_BIN ?? '', '/opt/homebrew/bin/soffice', '/usr/bin/soffice', '/usr/local/bin/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice'],
    pdftotext: ['/opt/homebrew/bin/pdftotext', '/usr/bin/pdftotext', '/usr/local/bin/pdftotext'],
  };
  return {
    resolve(name) {
      return candidates[name].find((candidate) => candidate.length > 0 && existsSync(candidate)) ?? null;
    },
    run: (command, args) => runWithLimit(command, args),
  };
}

/**
 * Lines macOS LibreOffice prints on successful runs too, so they never explain a failure:
 * the saved-state notice and the task-policy warning.
 */
const BENIGN_SOFFICE_LINE = /ApplePersistenceIgnoreState|Task policy set failed/;

/** Node's child_process echo of the command line; it names no failure and leaks temp paths. */
const COMMAND_ECHO_LINE = /^Command failed: /;

/**
 * Describe a failed LibreOffice conversion by the condition that failed (exit code or signal, and whether the
 * expected PDF was written), then the tool's output with known-benign macOS lines dropped.
 */
export function describeSofficeFailure(result: PdfToolResult, pdfName: string, pdfWritten: boolean): string {
  const status = result.signal ? `killed by ${result.signal}` : `exit ${result.code}`;
  const output = `${result.stderr}\n${result.stdout}`.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0 && !COMMAND_ECHO_LINE.test(line));
  const meaningful = output.filter((line) => !BENIGN_SOFFICE_LINE.test(line));
  const detail = meaningful.length > 0 ? ` (output: ${meaningful.join(' | ')})`
    : output.length > 0 ? ' (output: only known-benign macOS LibreOffice messages)' : '';
  return `${status}, ${pdfWritten ? `${pdfName} written` : `no ${pdfName} written`}${detail}`;
}

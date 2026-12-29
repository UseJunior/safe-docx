import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** `signal` is set when the process was killed by a signal (for example at the time limit). */
export type PdfToolResult = { code: number; stdout: string; stderr: string; signal?: string };

/** The two external tools a plain PDF render needs, injectable for tests. */
export type PdfRenderTools = {
  resolve(name: 'soffice' | 'pdftotext'): string | null;
  run(command: string, args: string[]): Promise<PdfToolResult>;
};

/**
 * Run a program and stop it at a time limit. On Linux `soffice` is a launcher that stops its child,
 * `soffice.bin`, when it receives SIGTERM; SIGKILL would end the launcher alone and leave the child
 * running (issue #2123). So SIGTERM comes first, and SIGKILL follows for a program that ignores it.
 */
export async function runWithLimit(command: string, args: string[], limitMs = 60_000, graceMs = 5_000): Promise<PdfToolResult> {
  let limitReached = false;
  let stoppedWith: 'SIGTERM' | 'SIGKILL' | undefined;
  let timer: NodeJS.Timeout | undefined;
  const result = (code: number, stdout: unknown, stderr: unknown, signal?: string | null): PdfToolResult => ({
    // A program may exit with 0 after SIGTERM. It was still stopped before it finished.
    code: limitReached && code === 0 ? 1 : code,
    stdout: String(stdout ?? ''),
    stderr: String(stderr || (limitReached && !stoppedWith ? `output still open after ${limitMs / 1000} seconds` : '')),
    ...(signal ? { signal } : {}),
  });
  try {
    const running = execFileAsync(command, args, { killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 });
    const { child } = running;
    // `kill` returns false when the program has already exited and only its output is still open.
    const stop = (signal: 'SIGTERM' | 'SIGKILL'): boolean => {
      const sent = child.kill(signal);
      if (sent) stoppedWith = signal;
      return sent;
    };
    // A process that still holds the output open must not keep us waiting.
    const closeOutput = (): void => { child.stdout?.destroy(); child.stderr?.destroy(); };
    timer = setTimeout(() => {
      limitReached = true;
      if (!stop('SIGTERM')) return closeOutput();
      timer = setTimeout(() => { stop('SIGKILL'); closeOutput(); }, graceMs);
    }, limitMs);
    const finished = await running;
    return result(0, finished.stdout, finished.stderr, stoppedWith);
  } catch (error) {
    const failure = error as { code?: number; signal?: string | null; stdout?: unknown; stderr?: unknown; message?: string };
    const signal = stoppedWith ?? failure.signal;
    // Only a spawn failure (ENOENT, EACCES: no exit code, no signal) falls back to Node's message; an exit or
    // signal failure's message is "Command failed: <full command line>", which would hide the real output.
    const message = typeof failure.code !== 'number' && !signal ? failure.message : '';
    return result(typeof failure.code === 'number' ? failure.code : 1, failure.stdout, failure.stderr || message, signal);
  } finally {
    clearTimeout(timer);
  }
}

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

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** `signal` is set when the process was killed by a signal (for example at the time limit). */
export type PdfToolResult = { code: number; stdout: string; stderr: string; signal?: string };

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
    // On a line of its own: LibreOffice's known harmless lines are dropped whole.
    stderr: limitReached && !stoppedWith ? `${String(stderr || '').trimEnd()}\noutput still open after ${limitMs / 1000} seconds\n`.trimStart() : String(stderr || ''),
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

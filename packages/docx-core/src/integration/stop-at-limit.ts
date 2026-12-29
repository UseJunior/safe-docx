import type { ChildProcess } from 'node:child_process';

/**
 * Stop a program when it reaches a time limit. On Linux `soffice` is a launcher and the work happens
 * in its child, `soffice.bin`. The launcher stops that child when it receives SIGTERM; SIGKILL would
 * end the launcher alone and leave the child running (issue #2123). So SIGTERM comes first, and
 * SIGKILL follows for a program that ignores it.
 *
 * @returns `reached` says whether the limit was reached; call `clear` once the program has ended.
 */
export function stopAtLimit(child: ChildProcess, limitMs: number, graceMs = 5_000): { reached(): boolean; clear(): void } {
  let reached = false;
  // Node waits for every holder of the output, so a process left behind must not keep us waiting.
  const closeOutput = (): void => { child.stdout?.destroy(); child.stderr?.destroy(); };
  let timer = setTimeout(() => {
    reached = true;
    // `kill` returns false when the program has already exited and only its output is still open.
    if (!child.kill('SIGTERM')) return closeOutput();
    timer = setTimeout(() => { child.kill('SIGKILL'); closeOutput(); }, graceMs);
  }, limitMs);
  return { reached: () => reached, clear: () => clearTimeout(timer) };
}

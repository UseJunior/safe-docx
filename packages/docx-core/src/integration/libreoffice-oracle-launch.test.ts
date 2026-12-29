/**
 * How the LibreOffice helper ends a launch, checked with stub programs so it runs without
 * LibreOffice. The stub that hangs has the shape of LibreOffice on Linux: a launcher that waits
 * for a child process doing the work.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2123
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { runSoffice } from './libreoffice-oracle.js';

describe('runSoffice', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'lo-launch-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const stub = (body: string): string => {
    const file = path.join(dir, 'soffice');
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  /** A stopped process that its parent has not collected yet (state Z) does not count as running. */
  const isRunning = (pid: number): boolean => {
    const lookup = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL' });
    if (lookup.error) throw lookup.error;
    const state = lookup.stdout.trim();
    return state !== '' && !state.startsWith('Z');
  };

  test('stops the child of the launcher when the time limit is reached', async () => {
    const pidFile = path.join(dir, 'child.pid');
    const ending = await runSoffice(stub(`sleep 60 & echo $! > "${pidFile}"; wait`), [], 1_000);
    expect(ending).toMatch(/^stopped at the 1 s limit after [\d.]+ s: \(no output\)$/);
    const child = Number(readFileSync(pidFile, 'utf8'));
    expect(child).toBeGreaterThan(0);
    await vi.waitFor(() => expect(isRunning(child)).toBe(false), { timeout: 20_000 });
  }, 40_000);

  test('reports the exit code, the signal and what was printed', async () => {
    expect(await runSoffice(stub('exit 0'), [], 10_000)).toMatch(/^exit code 0 after [\d.]+ s: \(no output\)$/);
    expect(await runSoffice(stub('echo out; echo problem >&2; exit 81'), [], 10_000)).toMatch(/^exit code 81 after [\d.]+ s: problem$/);
    expect(await runSoffice(stub('kill -SEGV $$'), [], 10_000)).toMatch(/^signal SIGSEGV after /);
  });

  test('reports a program that cannot be started', async () => {
    expect(await runSoffice(path.join(dir, 'missing'), [], 10_000)).toMatch(/^did not start \(.*ENOENT.*\) after /);
    expect(await runSoffice(path.join(stub('exit 0'), 'below-a-file'), [], 10_000)).toMatch(/^did not start \(.*ENOTDIR.*\) after /);
  });

  test('returns after the limit even when a detached process still holds the output', async () => {
    const pidFile = path.join(dir, 'stray.pid');
    const started = Date.now();
    const ending = await runSoffice(stub(`(sleep 60 & echo $! > "${pidFile}"); sleep 60`), [], 1_000);
    const elapsed = Date.now() - started;
    process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL');
    expect(ending).toMatch(/^stopped at the 1 s limit after /);
    expect(elapsed).toBeLessThan(30_000);
  }, 40_000);

  test('does not signal the launcher once it has exited', async () => {
    const pidFile = path.join(dir, 'stray.pid');
    const kill = vi.spyOn(process, 'kill');
    try {
      const ending = await runSoffice(stub(`sleep 60 & echo $! > "${pidFile}"`), [], 1_000);
      expect(ending).toMatch(/^stopped at the 1 s limit after /);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
      process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL');
    }
  }, 40_000);
});

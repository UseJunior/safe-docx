/**
 * How the LibreOffice helper ends a launch, checked with stub programs so it runs without
 * LibreOffice. The stub that hangs behaves like LibreOffice on Linux: a launcher that waits for a
 * child process doing the work, and stops that child when it receives SIGTERM.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2123
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { runSoffice } from './libreoffice-oracle.js';

/** Long enough for a stub to install its signal handler on a busy machine. */
const LIMIT_MS = 3_000;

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
    const ending = await runSoffice(stub(`trap 'kill $!; exit 255' TERM\nsleep 60 & echo $! > "${pidFile}"; wait`), [], LIMIT_MS);
    expect(ending).toMatch(/^stopped at the 3 s limit after [\d.]+ s: \(no output\)$/);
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

  test('says that a launch was stopped even when it then exits normally', async () => {
    const ending = await runSoffice(stub(`trap 'echo asked; exit 0' TERM\nwhile :; do sleep 0.1; done`), [], LIMIT_MS);
    expect(ending).toMatch(/^stopped at the 3 s limit after [\d.]+ s: asked$/);
  }, 40_000);

  test('forces a program that ignores the request to stop', async () => {
    const ending = await runSoffice(stub(`trap '' TERM\necho started\nwhile :; do sleep 0.1; done`), [], LIMIT_MS);
    expect(ending).toMatch(/^stopped at the 3 s limit after [\d.]+ s: started$/);
  }, 40_000);

  test.each([
    ['the launcher has already exited', ''],
    ['the launcher is stopped', '; sleep 60'],
  ])('returns when another process still holds the output and %s', async (_, then) => {
    const pidFile = path.join(dir, 'stray.pid');
    const started = Date.now();
    const ending = await runSoffice(stub(`(sleep 60 & echo $! > "${pidFile}")${then}`), [], LIMIT_MS);
    const elapsed = Date.now() - started;
    process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL');
    expect(ending).toMatch(/^stopped at the 3 s limit after /);
    expect(elapsed).toBeLessThan(30_000);
  }, 40_000);
});

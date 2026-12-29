import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { runWithLimit } from './run-with-limit.js';

/** Long enough for a stand-in program to install its signal handler on a busy machine. */
const LIMIT_MS = 3_000;

/** Stand-in programs, so these run without LibreOffice. See issue #2123. */
describe('runWithLimit', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'pdf-tools-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const stub = (body: string): string => {
    const file = path.join(dir, 'program');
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

  test('lets a launcher stop its child at the limit', async () => {
    const pidFile = path.join(dir, 'child.pid');
    const launcher = stub(`sleep 60 & child=$!\necho $child > "${pidFile}"\ntrap 'kill -9 $child; exit 255' TERM\nwait`);
    expect(await runWithLimit(launcher, [], LIMIT_MS, 20_000)).toEqual({ code: 255, stdout: '', stderr: '', signal: 'SIGTERM' });
    const child = Number(readFileSync(pidFile, 'utf8'));
    await vi.waitFor(() => expect(isRunning(child)).toBe(false), { timeout: 20_000 });
  }, 50_000);

  test('forces a program that ignores the first signal to stop', async () => {
    const stubborn = stub(`trap '' TERM\necho partial\nn=0; while [ $n -lt 60 ]; do sleep 1; n=$((n+1)); done`);
    expect(await runWithLimit(stubborn, [], LIMIT_MS, 500)).toEqual({ code: 1, stdout: 'partial\n', stderr: '', signal: 'SIGKILL' });
  }, 40_000);

  test('does not count a clean exit after the limit as success', async () => {
    const polite = stub(`trap 'exit 0' TERM\nn=0; while [ $n -lt 60 ]; do sleep 1; n=$((n+1)); done`);
    expect(await runWithLimit(polite, [], LIMIT_MS, 20_000)).toEqual({ code: 1, stdout: '', stderr: '', signal: 'SIGTERM' });
  }, 50_000);

  test('does not claim to have stopped a launcher that had already exited', async () => {
    const pidFile = path.join(dir, 'stray.pid');
    const verdict = await runWithLimit(stub(`printf warning >&2; sleep 60 & echo $! > "${pidFile}"`), [], LIMIT_MS, 20_000);
    process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL');
    expect(verdict).toEqual({ code: 1, stdout: '', stderr: 'warning\noutput still open after 3 seconds\n' });
  }, 50_000);

  test('reports normal endings as before', async () => {
    expect(await runWithLimit(stub('echo fine'), [])).toEqual({ code: 0, stdout: 'fine\n', stderr: '' });
    expect(await runWithLimit(stub('echo bad >&2; exit 3'), [])).toEqual({ code: 3, stdout: '', stderr: 'bad\n' });
    expect((await runWithLimit(path.join(dir, 'missing'), [])).stderr).toMatch(/ENOENT/);
  });
});

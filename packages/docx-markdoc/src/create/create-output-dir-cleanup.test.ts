import { chmod, mkdir, mkdtemp, open, readdir, realpath, rename, rm, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { itAllure as it } from '../../../docx-core/src/testing/allure-test.js';
import type { PdfRenderTools } from '../pdf/tools.js';
import { runCreateCommand } from './cli-create.js';

const UNKNOWN_TAG = '---\ntitle: T\n---\n{% bogus %}\nHello.\n{% /bogus %}\n';
const VALID = '# CONSENT\n\nThe Board approves the plan.\n\nThe officers may act.';

/**
 * A lock open that fails after the output directory is made. A source that
 * fails its checks fails before then and makes nothing (#1746), so the tests of
 * what a failed run takes back fail it here instead.
 */
const failingLock = (async () => { throw Object.assign(new Error('lock refused'), { code: 'ELOCKTEST' }); }) as unknown as typeof open;

async function exists(target: string): Promise<boolean> {
  return stat(target).then(() => true, () => false);
}

async function failure(promise: Promise<unknown>): Promise<Error & { code?: string; reportPath?: string | null }> {
  return promise.then(
    () => { throw new Error('expected the run to fail'); },
    (error: Error & { code?: string; reportPath?: string | null }) => error,
  );
}

/** A fake PDF renderer whose text layer drops a source word, so the word check fails and writes the report. */
const droppedWord: PdfRenderTools = {
  resolve: (name) => `/fake/${name}`,
  async run(command, args) {
    if (command.endsWith('soffice')) {
      const outdir = args[args.indexOf('--outdir') + 1]!;
      await mkdir(outdir, { recursive: true });
      await writeFile(path.join(outdir, 'input.pdf'), '%PDF-fake');
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: 'CONSENT\nThe Board approves plan.\nThe officers may act.\n\f', stderr: '' };
  },
};

/** Directory permissions bind only a non-root POSIX user. */
const itWithPermissions = process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it;

describe('create removes the output directories a failed run created (#1627)', () => {
  async function withDir(body: (dir: string) => Promise<void>): Promise<void> {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'sdx-create-outdir-')));
    try {
      await body(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it('leaves no new directories when the source fails validation', async () => {
    await withDir(async (dir) => {
      const source = path.join(dir, 'bad.mdoc');
      await writeFile(source, UNKNOWN_TAG);
      const error = await failure(runCreateCommand([source, path.join(dir, 'out', 'nested', 'deep'), '--no-pdf']));
      expect(error.code).toBe('UNSUPPORTED_CREATION_TAG');
      expect(await readdir(dir)).toEqual(['bad.mdoc']);

      // A Markdoc parse error, given a relative output path with a `.` and a trailing slash, behaves the same.
      const broken = path.join(dir, 'broken.mdoc');
      await writeFile(broken, '{% center %}\nUnclosed.\n');
      const relativeOut = `${path.relative(process.cwd(), path.join(dir, 'out2'))}/./x/`;
      expect((await failure(runCreateCommand([broken, relativeOut, '--no-pdf']))).code).toBe('INVALID_CREATION_MARKDOC');
      expect((await readdir(dir)).sort()).toEqual(['bad.mdoc', 'broken.mdoc']);
    });
  });

  it('keeps directories that existed before the run, empty or not', async () => {
    await withDir(async (dir) => {
      const source = path.join(dir, 'doc.mdoc');
      await writeFile(source, VALID);
      const existing = path.join(dir, 'existing');
      await mkdir(existing);
      expect((await failure(runCreateCommand([source, existing, '--no-pdf'], { fileOps: { open: failingLock } }))).code).toBe('ELOCKTEST');
      expect(await readdir(existing)).toEqual([]);

      // Only the levels this run created go: the pre-existing parent stays.
      expect((await failure(runCreateCommand([source, path.join(existing, 'new', 'deep'), '--no-pdf'], { fileOps: { open: failingLock } }))).code).toBe('ELOCKTEST');
      expect(await readdir(existing)).toEqual([]);
    });
  });

  it('removes only the created levels below a symlinked parent', async () => {
    await withDir(async (dir) => {
      const source = path.join(dir, 'doc.mdoc');
      await writeFile(source, VALID);
      const real = path.join(dir, 'real');
      await mkdir(real);
      await symlink(real, path.join(dir, 'link'));
      expect((await failure(runCreateCommand([source, path.join(dir, 'link', 'new', 'deep'), '--no-pdf'], { fileOps: { open: failingLock } }))).code).toBe('ELOCKTEST');
      expect(await readdir(real)).toEqual([]);
      expect((await readdir(dir)).sort()).toEqual(['doc.mdoc', 'link', 'real']);

      // `..` after a symlink resolves physically: lexical/.. is real, not dir. Cleanup removes the directories mkdir
      // really created (real/new/deep), and a pre-existing empty dir/new/deep that a lexical path would name stays.
      await mkdir(path.join(real, 'sub'));
      await symlink(path.join(real, 'sub'), path.join(dir, 'lexical'));
      await mkdir(path.join(dir, 'new', 'deep'), { recursive: true });
      expect((await failure(runCreateCommand([source, `${dir}/lexical/../new/deep`, '--no-pdf'], { fileOps: { open: failingLock } }))).code).toBe('ELOCKTEST');
      expect(await readdir(real)).toEqual(['sub']);
      expect(await readdir(path.join(dir, 'new'))).toEqual(['deep']);
    });
  });

  it('removes a created level that a later `..` steps back out of, and keeps one that existed', async () => {
    await withDir(async (dir) => {
      const source = path.join(dir, 'doc.mdoc');
      await writeFile(source, VALID);
      // mkdir -p of new/../sibling/deep creates new as well as sibling and sibling/deep.
      const error = await failure(runCreateCommand([source, `${dir}/new/../sibling/deep`, '--no-pdf'], { fileOps: { open: failingLock } }));
      expect(error.code).toBe('ELOCKTEST');
      expect(await readdir(dir)).toEqual(['doc.mdoc']);

      // A kept branch does not stop the cleanup: new goes even though sibling/deep holds another writer's file.
      const occupy = (async (file: string) => {
        await writeFile(path.join(path.dirname(file), 'other.txt'), 'theirs');
        throw Object.assign(new Error('lock refused'), { code: 'ELOCKTEST' });
      }) as unknown as typeof open;
      await failure(runCreateCommand([source, `${dir}/new/../sibling/deep`, '--no-pdf'], { fileOps: { open: occupy } }));
      expect((await readdir(dir)).sort()).toEqual(['doc.mdoc', 'sibling']);
      expect(await readdir(path.join(dir, 'sibling', 'deep'))).toEqual(['other.txt']);
      await rm(path.join(dir, 'sibling'), { recursive: true });

      await mkdir(path.join(dir, 'new'));
      await failure(runCreateCommand([source, `${dir}/new/../sibling/deep`, '--no-pdf'], { fileOps: { open: failingLock } }));
      expect((await readdir(dir)).sort()).toEqual(['doc.mdoc', 'new']);
      expect(await readdir(path.join(dir, 'new'))).toEqual([]);
    });
  });

  it('removes the levels it created when creating the output directory itself fails', async () => {
    await withDir(async (dir) => {
      const source = path.join(dir, 'doc.mdoc');
      await writeFile(source, VALID);
      await writeFile(path.join(dir, 'afile'), 'not a directory');
      // new is created, then afile/deep cannot be: the mkdir error is reported and new is taken back.
      const error = await failure(runCreateCommand([source, `${dir}/new/../afile/deep`, '--no-pdf']));
      expect(error.code).toMatch(/^(ENOTDIR|EEXIST)$/u);
      expect((await readdir(dir)).sort()).toEqual(['afile', 'doc.mdoc']);

      // A source that fails its checks reports them, not the output path's problem (#1746).
      const bad = path.join(dir, 'bad.mdoc');
      await writeFile(bad, UNKNOWN_TAG);
      expect((await failure(runCreateCommand([bad, path.join(dir, 'afile'), '--no-pdf']))).code).toBe('UNSUPPORTED_CREATION_TAG');
    });
  });

  it('keeps a created directory that holds the failed-verification report', async () => {
    await withDir(async (dir) => {
      const source = path.join(dir, 'consent.mdoc');
      await writeFile(source, VALID);
      const out = path.join(dir, 'v', 'a', 'b');
      const error = await failure(runCreateCommand([source, out, '--pdf'], { renderTools: droppedWord }));
      expect(error.code).toBe('CREATION_PDF_WORDS_MISMATCH');
      expect(error.reportPath).toBe(path.join(out, 'consent.failed-verification.json'));
      expect(await readdir(out)).toEqual(['consent.failed-verification.json']);
    });
  });

  it('removes a created directory when taking the lock fails, and still reports the lock error', async () => {
    await withDir(async (dir) => {
      const source = path.join(dir, 'doc.mdoc');
      await writeFile(source, VALID);
      const failingLockOpen = (async () => { throw Object.assign(new Error('no space for the lock'), { code: 'ENOSPC' }); }) as unknown as typeof open;
      const error = await failure(runCreateCommand([source, path.join(dir, 'out', 'deep'), '--no-pdf'], { fileOps: { open: failingLockOpen } }));
      expect(error.message).toBe('no space for the lock');
      expect(await exists(path.join(dir, 'out'))).toBe(false);
    });
  });

  it('keeps a created directory another run is publishing to', async () => {
    await withDir(async (dir) => {
      const source = path.join(dir, 'doc.mdoc');
      await writeFile(source, VALID);
      const out = path.join(dir, 'out', 'deep');
      // Another writer drops a file into the new directory while this run is failing.
      const openAndOccupy = (async (file: string) => {
        await writeFile(path.join(path.dirname(file), 'other.txt'), 'theirs');
        throw Object.assign(new Error('lock refused'), { code: 'ELOCKTEST' });
      }) as unknown as typeof open;
      await failure(runCreateCommand([source, out, '--no-pdf'], { fileOps: { open: openAndOccupy } }));
      expect(await readdir(out)).toEqual(['other.txt']);
    });
  });

  it('keeps a directory that replaced the one it created', async () => {
    await withDir(async (dir) => {
      const source = path.join(dir, 'doc.mdoc');
      await writeFile(source, VALID);
      const out = path.join(dir, 'out');
      // While the lock is taken, the created directory moves away and a new empty one takes its path.
      const swapThenFail = (async () => {
        await rename(out, path.join(dir, 'moved'));
        await mkdir(out);
        throw new Error('original lock error');
      }) as unknown as typeof open;
      const error = await failure(runCreateCommand([source, out, '--no-pdf'], { fileOps: { open: swapThenFail } }));
      expect(error.message).toBe('original lock error');
      expect(await readdir(out)).toEqual([]);
      expect(await readdir(path.join(dir, 'moved'))).toEqual([]);
    });
  });

  itWithPermissions('reports the original error when a created directory cannot be removed', async () => {
    await withDir(async (dir) => {
      const source = path.join(dir, 'doc.mdoc');
      await writeFile(source, VALID);
      const out = path.join(dir, 'out', 'deep');
      // A read-only parent makes rmdir of out/deep fail with EACCES.
      const lockThenLockParent = (async () => {
        await chmod(path.join(dir, 'out'), 0o555);
        throw Object.assign(new Error('lock refused'), { code: 'ELOCKTEST' });
      }) as unknown as typeof open;
      try {
        const error = await failure(runCreateCommand([source, out, '--no-pdf'], { fileOps: { open: lockThenLockParent } }));
        expect(error.code).toBe('ELOCKTEST');
        expect(await readdir(out)).toEqual([]);
      } finally {
        await chmod(path.join(dir, 'out'), 0o755);
      }
      await rmdir(out);
    });
  });

  it('leaves a successful run in a new nested directory unchanged', async () => {
    await withDir(async (dir) => {
      const source = path.join(dir, 'doc.mdoc');
      await writeFile(source, VALID);
      const out = path.join(dir, 'ok', 'nested');
      const result = await runCreateCommand([source, out, '--no-pdf']);
      expect(result.outputs.docx).toBe(path.join(out, 'doc.docx'));
      expect((await readdir(out)).sort()).toEqual(['doc.docx', 'doc.txt', 'doc.verification.json']);
    });
  });
});

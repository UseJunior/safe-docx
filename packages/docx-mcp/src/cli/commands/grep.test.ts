import { describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { makeStrictDocx } from '../../testing/docx_test_utils.js';
import { createTrackedTempDir, registerCleanup } from '../../testing/session-test-utils.js';
import { runGrepCommand } from './grep.js';
import { CliCommandFailure } from '../tool_runner.js';

const BODY_TEXT = 'Alpha bravo charlie.';

async function writeFixtures(): Promise<{ transitionalPath: string; strictPath: string }> {
  const dir = await createTrackedTempDir('safe-docx-cli-grep-');
  const transitional = await buildSyntheticDocx({ paragraphs: [BODY_TEXT] });
  const strict = await makeStrictDocx(transitional);
  const transitionalPath = path.join(dir, 'transitional.docx');
  const strictPath = path.join(dir, 'strict.docx');
  await fs.writeFile(transitionalPath, new Uint8Array(transitional));
  await fs.writeFile(strictPath, new Uint8Array(strict));
  return { transitionalPath, strictPath };
}

function capture() {
  const out: string[] = [];
  const errors: string[] = [];
  return {
    out,
    errors,
    opts: { write: (line: string) => out.push(line), writeError: (line: string) => errors.push(line) },
  };
}

describe('safe-docx grep command on a WML Strict file', () => {
  registerCleanup();

  // @conformance ECMA-376 edition 5, Part 1 § 2.1
  test('a single Strict file fails with the structured refusal and no stack (#1025)', async () => {
    let strictPath: string;
    let failure: unknown;
    const io = capture();

    ({ strictPath } = await writeFixtures());

    failure = await runGrepCommand({ pattern: 'Alpha', files: [strictPath] }, io.opts).then(
      () => undefined,
      (error: unknown) => error,
    );

    {
      expect(io.out).toEqual([]);
      expect(io.errors).toHaveLength(1);
      const parsed = JSON.parse(io.errors[0]!) as { success: boolean; error: { code: string; message: string; hint?: string } };
      expect(parsed.success).toBe(false);
      expect(parsed.error.code).toBe('UNSUPPORTED_CONFORMANCE_CLASS');
      expect(parsed.error.message).toContain('WML Strict');
      expect(parsed.error.hint).toMatch(/Transitional/);
    }

    expect(failure).toBeInstanceOf(CliCommandFailure);
    expect((failure as Error).message).toBe('grep failed');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 2.1
  test('a Strict file beside a Transitional one is reported in human and JSON output (#1025)', async () => {
    let strictPath: string;
    let transitionalPath: string;
    const human = capture();
    const json = capture();

    ({ strictPath, transitionalPath } = await writeFixtures());

    await runGrepCommand({ pattern: 'Alpha', files: [strictPath, transitionalPath] }, human.opts);
    await runGrepCommand({ pattern: 'Alpha', files: [strictPath, transitionalPath], json: true }, json.opts);

    {
      expect(human.out).toHaveLength(1);
      const text = human.out[0]!;
      expect(text).toContain(`${strictPath}: UNSUPPORTED_CONFORMANCE_CLASS: `);
      expect(text).toContain('WML Strict');
      expect(text).toContain(`${transitionalPath}:`);
      expect(text).not.toContain('No matches found.');
    }

    {
      expect(json.out).toHaveLength(1);
      const parsed = JSON.parse(json.out[0]!) as { success: boolean; files: Array<Record<string, unknown>> };
      expect(parsed.success).toBe(true);
      const refused = parsed.files.find((f) => f.file_path === strictPath);
      expect(refused?.error_code).toBe('UNSUPPORTED_CONFORMANCE_CLASS');
      expect(String(refused?.error)).toContain('WML Strict');
      const searched = parsed.files.find((f) => f.file_path === transitionalPath);
      expect(searched?.total_matches).toBe(1);
    }
  });
});

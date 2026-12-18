import { describe, expect, vi, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createProgram } from './index.js';
import type { CompareCommandArgs } from './commands/compare.js';
import { makeMinimalDocx } from '../testing/docx_test_utils.js';
import { createTrackedTempDir, registerCleanup } from '../testing/session-test-utils.js';
import { UnsupportedConformanceClassError } from '@usejunior/docx-core';
import { CliCommandFailure } from './tool_runner.js';

registerCleanup();

describe('safe-docx CLI routing', () => {
  test('defaults to serve command when no subcommand is provided', async () => {
    const serve = vi.fn(async () => undefined);
    const compare = vi.fn(async () => ({
      output: '/tmp/out.docx',
      package_base: 'revised' as const,
      bytes: 12,
      stats: {},
    }));

    const output: string[] = [];

    let program: ReturnType<typeof createProgram>;
    program = createProgram({
      serve,
      compare,
      write: (line) => output.push(line),
    });

    await program.parseAsync(['node', 'safe-docx']);

    expect(serve).toHaveBeenCalledTimes(1);
    expect(compare).not.toHaveBeenCalled();
    expect(output).toEqual([]);
  });

  test('routes compare command with parsed options', async () => {
    const serve = vi.fn(async () => undefined);
    const compare = vi.fn(async (args: CompareCommandArgs) => ({
      output: args.outputPath ?? '/tmp/default.docx',
      package_base: 'revised' as const,
      bytes: 99,
      stats: { ok: true },
    }));

    const output: string[] = [];
    const program = createProgram({
      serve,
      compare,
      write: (line) => output.push(line),
    });

    await program.parseAsync([
      'node',
      'safe-docx',
      'compare',
      'original.docx',
      'revised.docx',
      'result.docx',
      '--author',
      'Junior',
    ]);

    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare).toHaveBeenCalledWith({
      originalPath: 'original.docx',
      revisedPath: 'revised.docx',
      outputPath: 'result.docx',
      author: 'Junior',
    });
    expect(serve).not.toHaveBeenCalled();
    expect(output).toHaveLength(1);
    expect(output[0]).toContain('"output":"result.docx"');
  });

  test('prints compare warnings to stderr and keeps them in the JSON line (#1029)', async () => {
    const warning = 'Unrepresented change: removed default footer in section 1 (sectionIndex 0) has no tracked-change markup in the redline';
    const compare = vi.fn(async (args: CompareCommandArgs) => ({
      output: args.outputPath ?? '/tmp/default.docx',
      package_base: 'revised' as const,
      bytes: 99,
      stats: {},
      unrepresented_changes: [{ scope: 'footer' as const, kind: 'removed' as const, sectionIndex: 0, role: 'default' as const }],
      warnings: [warning],
    }));
    const output: string[] = [];
    const errors: string[] = [];
    const program = createProgram({
      serve: vi.fn(async () => undefined),
      compare,
      write: (line) => output.push(line),
      writeError: (line) => errors.push(line),
    });

    await program.parseAsync(['node', 'safe-docx', 'compare', 'original.docx', 'revised.docx']);

    {
      expect(errors).toEqual([warning]);
      expect(output).toHaveLength(1);
      const parsed = JSON.parse(output[0]!) as Record<string, unknown>;
      expect(parsed.unrepresented_changes).toEqual([{ scope: 'footer', kind: 'removed', sectionIndex: 0, role: 'default' }]);
      expect(parsed.warnings).toEqual([warning]);
    }
  });

  test(
    'routes compare -o to the output path',
    async () => {
      const compare = vi.fn(async (args: CompareCommandArgs) => ({
        output: args.outputPath ?? '/tmp/default.docx',
        package_base: 'revised' as const,
        bytes: 1,
        stats: {},
      }));
      const program = createProgram({ serve: vi.fn(async () => undefined), compare, write: () => undefined });

      await program.parseAsync(['node', 'safe-docx', 'compare', 'original.docx', 'revised.docx', '-o', 'result.docx']);

      expect(compare).toHaveBeenCalledWith(expect.objectContaining({ outputPath: 'result.docx' }));
    },
  );

  test(
    'routes compare --output to the output path',
    async () => {
      const compare = vi.fn(async (args: CompareCommandArgs) => ({
        output: args.outputPath ?? '/tmp/default.docx',
        package_base: 'revised' as const,
        bytes: 1,
        stats: {},
      }));
      const program = createProgram({ serve: vi.fn(async () => undefined), compare, write: () => undefined });

      await program.parseAsync(['node', 'safe-docx', 'compare', '--output', 'result.docx', 'original.docx', 'revised.docx']);

      expect(compare).toHaveBeenCalledWith(expect.objectContaining({ outputPath: 'result.docx' }));
    },
  );

  test(
    'rejects positional and flagged compare outputs together',
    async () => {
      const program = createProgram({ write: () => undefined });

      await expect(
        program.parseAsync([
          'node',
          'safe-docx',
          'compare',
          'original.docx',
          'revised.docx',
          'positional.docx',
          '-o',
          'flagged.docx',
        ]),
      ).rejects.toThrow('compare output cannot be supplied both positionally and with -o/--output.');
    },
  );

  test(
    'reports an unknown single-dash compare option',
    async () => {
      const program = createProgram({ write: () => undefined });

      await expect(
        program.parseAsync(['node', 'safe-docx', 'compare', 'original.docx', 'revised.docx', '-x']),
      ).rejects.toThrow('Unknown option for compare command: -x');
    },
  );

  test('shows help text and does not invoke command handlers', async () => {
    const serve = vi.fn(async () => undefined);
    const compare = vi.fn(async () => ({
      output: '/tmp/out.docx',
      package_base: 'revised' as const,
      bytes: 1,
      stats: {},
    }));

    const output: string[] = [];
    const program = createProgram({
      serve,
      compare,
      write: (line) => output.push(line),
    });

    await program.parseAsync(['node', 'safe-docx', '--help']);

    expect(output).toHaveLength(1);
    expect(output[0]).toContain('safe-docx CLI');
    expect(output[0]).toContain('compare <original> <revised> [output]');
    expect(output[0]).toContain('-o, --output <path>');
    expect(output[0]).toContain('Output always uses the revised-based tagged package');
    expect(serve).not.toHaveBeenCalled();
    expect(compare).not.toHaveBeenCalled();
  });

  test('rejects retired comparison selectors', async () => {
    const program = createProgram({ write: () => undefined });

    {
      for (const option of ['--engine', '--mode', '--premerge-runs']) {
        await expect(program.parseAsync([
          'node',
          'safe-docx',
          'compare',
          'original.docx',
          'revised.docx',
          option,
          'legacy-value',
        ])).rejects.toThrow(`Unknown option for compare command: ${option}`);
      }
    }
  });

  test('rejects unknown commands with actionable message', async () => {
    const program = createProgram({
      serve: vi.fn(async () => undefined),
      compare: vi.fn(async () => ({
        output: '/tmp/out.docx',
        package_base: 'revised' as const,
        bytes: 1,
        stats: {},
      })),
      write: () => undefined,
    });

    await expect(program.parseAsync(['node', 'safe-docx', 'unknown'])).rejects.toThrow(
      'Unknown command: unknown. Use --help to see available commands.',
    );
  });
});

describe('safe-docx CLI — generic tool routing', () => {
  test('routes read-file to tool dispatch', async () => {
    const tmpDir = await createTrackedTempDir();
    const inputPath = path.join(tmpDir, 'test.docx');
    const buf = await makeMinimalDocx(['Hello world']);
    await fs.writeFile(inputPath, new Uint8Array(buf));

    const output: string[] = [];
    const errors: string[] = [];
    const program = createProgram({
      serve: vi.fn(async () => undefined),
      compare: vi.fn(async () => ({ output: '', package_base: 'revised' as const, bytes: 0, stats: {} })),
      write: (line) => output.push(line),
      writeError: (line) => errors.push(line),
    });

    await program.parseAsync(['node', 'safe-docx', 'read-file', inputPath]);

    {
      expect(errors).toHaveLength(0);
      expect(output).toHaveLength(1);
      const result = JSON.parse(output[0]!) as { success: boolean; content: string };
      expect(result.success).toBe(true);
      expect(result.content).toContain('Hello world');
    }
  });

  test('routes read-file --help to per-tool help', async () => {
    const output: string[] = [];
    const program = createProgram({
      serve: vi.fn(async () => undefined),
      compare: vi.fn(async () => ({ output: '', package_base: 'revised' as const, bytes: 0, stats: {} })),
      write: (line) => output.push(line),
      writeError: () => undefined,
    });

    await program.parseAsync(['node', 'safe-docx', 'read-file', '--help']);

    expect(output).toHaveLength(1);
    expect(output[0]).toContain('safe-docx read-file');
    expect(output[0]).toContain('--format');
  });

  test('top-level --help shows all tools', async () => {
    const output: string[] = [];
    const program = createProgram({
      serve: vi.fn(async () => undefined),
      compare: vi.fn(async () => ({ output: '', package_base: 'revised' as const, bytes: 0, stats: {} })),
      write: (line) => output.push(line),
      writeError: () => undefined,
    });

    await program.parseAsync(['node', 'safe-docx', '--help']);

    {
      expect(output).toHaveLength(1);
      const helpText = output[0]!;
      expect(helpText).toContain('read-file');
      expect(helpText).toContain('replace-text');
      expect(helpText).toContain('insert-paragraph');
      expect(helpText).toContain('save');
      expect(helpText).toContain('grep');
      expect(helpText).toContain('edit');
    }
  });

  test('routes edit command to edit handler', async () => {
    const tmpDir = await createTrackedTempDir();
    const inputPath = path.join(tmpDir, 'test.docx');
    const buf = await makeMinimalDocx(['Hello world']);
    await fs.writeFile(inputPath, new Uint8Array(buf));

    const output: string[] = [];
    const errors: string[] = [];
    const program = createProgram({
      serve: vi.fn(async () => undefined),
      compare: vi.fn(async () => ({ output: '', package_base: 'revised' as const, bytes: 0, stats: {} })),
      write: (line) => output.push(line),
      writeError: (line) => errors.push(line),
    });

    await expect(
      program.parseAsync(['node', 'safe-docx', 'edit', inputPath, '--replace', '_bk_unknown', 'old', 'new']),
    ).rejects.toThrow();
  });

  test('existing serve routing is unchanged', async () => {
    const serve = vi.fn(async () => undefined);
    const program = createProgram({
      serve,
      compare: vi.fn(async () => ({ output: '', package_base: 'revised' as const, bytes: 0, stats: {} })),
      write: () => undefined,
      writeError: () => undefined,
    });

    await program.parseAsync(['node', 'safe-docx', 'serve']);

    expect(serve).toHaveBeenCalledTimes(1);
  });
  test('compare surfaces a WML Strict refusal as structured JSON without a stack (#1025)', async () => {
    const errors: string[] = [];
    const output: string[] = [];
    let program: ReturnType<typeof createProgram>;
    let failure: unknown;

    {
      const compare = vi.fn(async () => {
        throw new UnsupportedConformanceClassError({ side: 'revised' });
      });
      program = createProgram({
        serve: vi.fn(async () => undefined),
        compare,
        write: (line) => output.push(line),
        writeError: (line) => errors.push(line),
      });
    }

    failure = await program
      .parseAsync(['node', 'safe-docx', 'compare', 'original.docx', 'strict.docx'])
      .then(() => undefined, (error: unknown) => error);

    {
      expect(output).toEqual([]);
      expect(errors).toHaveLength(1);
      const parsed = JSON.parse(errors[0]!) as { success: boolean; error: { code: string; message: string; hint?: string } };
      expect(parsed.success).toBe(false);
      expect(parsed.error.code).toBe('UNSUPPORTED_CONFORMANCE_CLASS');
      expect(parsed.error.message).toContain('WML Strict');
      expect(parsed.error.message).toContain("the revised document's word/document.xml");
      expect(parsed.error.hint).toMatch(/Transitional/);
    }

    expect(failure).toBeInstanceOf(CliCommandFailure);
    expect((failure as Error).message).toBe('compare failed');
  });
});

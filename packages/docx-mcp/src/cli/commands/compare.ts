import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  compareDocuments,
  DEFAULT_COMPARE_REVISION_GROUPING,
  type CompareRevisionGrouping,
  formatUnrepresentedChangeWarnings,
  type UnrepresentedChange,
} from '@usejunior/docx-compare';

export interface CompareCommandArgs {
  originalPath: string;
  revisedPath: string;
  outputPath?: string;
  author?: string;
  /** Default: {@link DEFAULT_COMPARE_REVISION_GROUPING} (`readable-semantic`). */
  revisionGrouping?: CompareRevisionGrouping;
  /** Default: true. `--no-moves` sets false. */
  detectMoves?: boolean;
  /** Default: false (revisions dated now). `--no-date` sets true: new revisions carry no `w:date`. */
  omitDate?: boolean;
  /** Default: false. `--ignore-formatting` sets true: formatting-only differences are not tracked. */
  ignoreFormatting?: boolean;
  /** Default: false. `--revision-fidelity` sets true: verify every final story before writing. */
  revisionFidelity?: boolean;
  /**
   * `--max-paragraphs <n>`: refuse either input past n paragraphs. Default:
   * `SAFE_DOCX_COMPARE_MAX_PARAGRAPHS`, else the library's limit.
   */
  maxParagraphs?: number;
}

export interface CompareCommandResult {
  output: string;
  package_base: 'revised';
  bytes: number;
  stats: unknown;
  /**
   * Input differences the redline carries without revision markup (#1029).
   * Present only when the comparison reported at least one.
   */
  unrepresented_changes?: UnrepresentedChange[];
  /** One human-readable warning per unrepresented change; also printed to stderr. */
  warnings?: string[];
}

export interface CompareCommandDependencies {
  compare: typeof compareDocuments;
}

const DEFAULT_DEPENDENCIES: CompareCommandDependencies = {
  compare: compareDocuments,
};

async function writeFileAtomically(target: string, contents: Buffer | string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const temporary = join(
    dirname(target),
    `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporary, contents, { flag: 'wx' });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

function defaultOutputPath(revisedPath: string): string {
  return revisedPath.replace(/\.docx$/i, '') + '.REDLINE.docx';
}

export async function runCompareCommand(
  args: CompareCommandArgs,
  dependencies: CompareCommandDependencies = DEFAULT_DEPENDENCIES,
): Promise<CompareCommandResult> {
  const originalAbs = resolve(args.originalPath);
  const revisedAbs = resolve(args.revisedPath);
  const outputAbs = resolve(args.outputPath ?? defaultOutputPath(revisedAbs));
  const [originalBuffer, revisedBuffer] = await Promise.all([
    readFile(originalAbs),
    readFile(revisedAbs),
  ]);

  const result = await dependencies.compare(originalBuffer, revisedBuffer, {
    author: args.author ?? 'Comparison',
    revisionGrouping: args.revisionGrouping ?? DEFAULT_COMPARE_REVISION_GROUPING,
    detectMoves: args.detectMoves ?? true,
    ...(args.omitDate ? { date: null } : {}),
    ...(args.ignoreFormatting ? { ignoreFormatting: true } : {}),
    ...(args.revisionFidelity ? { revisionFidelity: true } : {}),
    ...(args.maxParagraphs === undefined ? {} : { limits: { maxParagraphs: args.maxParagraphs } }),
    // The caller compares their own files: show them the full error.
    errorDetail: 'full',
  });
  await writeFileAtomically(outputAbs, result.document);

  const unrepresented = result.unrepresentedChanges ?? [];
  return {
    output: outputAbs,
    package_base: 'revised',
    bytes: result.document.length,
    stats: result.stats,
    ...(unrepresented.length > 0
      ? {
          unrepresented_changes: unrepresented,
          warnings: formatUnrepresentedChangeWarnings(unrepresented),
        }
      : {}),
  };
}

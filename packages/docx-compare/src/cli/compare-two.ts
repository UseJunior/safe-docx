import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { compareDocuments } from '../index.js';
import { DEFAULT_COMPARISON_LIMITS } from '../admission.js';
import {
  COMPARE_REVISION_GROUPINGS,
  DEFAULT_COMPARE_REVISION_GROUPING,
  parseCompareRevisionGrouping,
  type CompareRevisionGrouping,
  type UnrepresentedChange,
} from '../compare-types.js';
import { comparisonErrorInfo, isComparisonOptionError, type ComparisonErrorFamily } from '../errors.js';
import { formatUnrepresentedChangeWarnings } from '../unrepresented-change-warnings.js';

const USAGE =
  'Usage: docx-comparison <original.docx> <revised.docx> [output.docx] ' +
  '[--author "Name"] [--grouping <' + COMPARE_REVISION_GROUPINGS.join('|') + '>] [--no-moves] [--no-date] ' +
  '[--ignore-formatting] [--revision-fidelity] [--max-paragraphs <n>] [--force]\n' +
  '  --author <name>    Track-changes author (default: Comparison)\n' +
  '  --grouping <mode>  Revision grouping (default: ' + DEFAULT_COMPARE_REVISION_GROUPING + '). ' +
  'readable-semantic shows each rewritten passage as one deletion and one insertion; ' +
  'token-minimal emits the smallest word-level deletion/insertion set.\n' +
  '  --no-moves         Do not detect moved content (moves are detected by default)\n' +
  '  --no-date          Omit w:date from the revisions this comparison creates (default: current time); ' +
  'move-range start markers, where the schema requires w:date, get 1970-01-01T00:00:00Z; ' +
  'revisions already in the inputs keep their dates\n' +
  '  --ignore-formatting  Do not track formatting-only differences\n' +
  '  --revision-fidelity  Also verify every story of the final package against both inputs before writing it\n' +
  '  --max-paragraphs <n>  Refuse when either side would compare more than n paragraphs, unchanged runs aside ' +
  '(DOCUMENT_TOO_LARGE; default ' +
  DEFAULT_COMPARISON_LIMITS.maxParagraphs + '). Raise it together with the heap: ' +
  'NODE_OPTIONS=--max-old-space-size=<MB>\n' +
  '  --force            Overwrite the output file if it exists (refused by default)\n' +
  'Output: one JSON line on stdout. On failure, one JSON line {"error":{code,family,message,hint}} on stderr ' +
  'and exit status 2 (usage, or output exists), 3 (ComparisonInputError), 4 (UnsupportedContent), ' +
  '5 (ComparisonProofFailure), 6 (ComparisonTimeout) or 1 (ComparisonInternalError, anything else).\n' +
  'Comparison always publishes the revised-based tagged package; engine, mode, strategy, premerge, ' +
  'and word-refinement selectors have been removed.\n' +
  'Stats: insertions/deletions count contiguous revision ranges; insertedAtoms/deletedAtoms use the tagged-token-v1 unit; ' +
  'modifications counts modified paragraphs and formatChanges is separate; moves counts detected moves ' +
  '(moveFromRanges/moveToRanges count their ranges), never also counted as insertions/deletions; ' +
  'styleDefinitionChanges counts the formatting-change records written into style definitions, which formatChanges ' +
  'does not count; numberingLevelChanges is always 0, since a list-definition change is reported as a warning.';

export interface ParsedCompareCliArgs {
  originalPath: string;
  revisedPath: string;
  outputPath?: string;
  options: {
    author: string;
    revisionGrouping: CompareRevisionGrouping;
    detectMoves: boolean;
    omitDate: boolean;
    ignoreFormatting: boolean;
    revisionFidelity: boolean;
    maxParagraphs?: number;
    force: boolean;
  };
}

/**
 * A command-line misuse (bad flag, missing value, existing output without
 * `--force`). Not a comparison error: it has a `code` but no `family`.
 */
export class CompareCliUsageError extends Error {
  readonly code: string;
  constructor(message: string, code = 'CLI_USAGE') {
    super(message);
    this.name = 'CompareCliUsageError';
    this.code = code;
  }
}

/** Exit status for each comparison error family; see the usage text. */
export const COMPARE_CLI_EXIT_CODES: Readonly<Record<ComparisonErrorFamily | 'usage', number>> = {
  usage: 2,
  ComparisonInputError: 3,
  UnsupportedContent: 4,
  ComparisonProofFailure: 5,
  ComparisonTimeout: 6,
  ComparisonInternalError: 1,
};

export interface CompareCliErrorReport {
  exitCode: number;
  /** Serialized as one JSON line on stderr. */
  payload: {
    error: {
      code: string;
      family?: ComparisonErrorFamily;
      message: string;
      hint?: string;
      /**
       * `DOCUMENT_TOO_LARGE` only: the paragraphs each side would compare,
       * each document's own count, and the limit applied.
       */
      paragraphs?: { original: number; revised: number };
      documentParagraphs?: { original: number; revised: number };
      limit?: number;
    };
  };
}

const INPUT_FILE_ERROR_CODES = new Set(['ENOENT', 'EACCES', 'EISDIR', 'ENOTDIR', 'EPERM']);

const DOCUMENT_TOO_LARGE_CLI_HINT =
  'Pass --max-paragraphs <n> above the larger count and raise the heap with ' +
  'NODE_OPTIONS=--max-old-space-size=<MB> (about 0.4 MB per paragraph; see the docx-compare README, ' +
  '"Document size and memory").';

/** Map any error the CLI raises to its exit status and stderr JSON. */
export function compareCliErrorReport(error: unknown): CompareCliErrorReport {
  const message = error instanceof Error ? error.message : String(error);
  const hint = typeof (error as { hint?: unknown } | null)?.hint === 'string'
    ? (error as { hint: string }).hint
    : undefined;
  // Only option-validation TypeErrors are usage errors; a TypeError from a
  // defect reaches the internal-error branch below.
  if (error instanceof CompareCliUsageError || isComparisonOptionError(error)) {
    return {
      exitCode: COMPARE_CLI_EXIT_CODES.usage,
      payload: { error: { code: error instanceof CompareCliUsageError ? error.code : 'CLI_USAGE', message } },
    };
  }
  const info = comparisonErrorInfo(error);
  if (info) {
    // The library's hint names its option; on the command line the remedy is a flag.
    const tooLarge = info.code === 'DOCUMENT_TOO_LARGE';
    const cliHint = tooLarge ? DOCUMENT_TOO_LARGE_CLI_HINT : hint;
    const sizes = tooLarge
      ? {
          paragraphs: (error as { paragraphs: { original: number; revised: number } }).paragraphs,
          ...((error as { documentParagraphs?: unknown }).documentParagraphs === undefined
            ? {}
            : { documentParagraphs: (error as { documentParagraphs: { original: number; revised: number } }).documentParagraphs }),
          limit: (error as { limit: number }).limit,
        }
      : {};
    return {
      exitCode: COMPARE_CLI_EXIT_CODES[info.family],
      payload: { error: { code: info.code, family: info.family, message, ...(cliHint ? { hint: cliHint } : {}), ...sizes } },
    };
  }
  const systemCode = (error as { code?: unknown } | null)?.code;
  if (typeof systemCode === 'string' && INPUT_FILE_ERROR_CODES.has(systemCode)) {
    return {
      exitCode: COMPARE_CLI_EXIT_CODES.ComparisonInputError,
      payload: { error: { code: 'CLI_INPUT_FILE_UNREADABLE', family: 'ComparisonInputError', message } },
    };
  }
  return {
    exitCode: COMPARE_CLI_EXIT_CODES.ComparisonInternalError,
    payload: { error: { code: 'CLI_INTERNAL_ERROR', family: 'ComparisonInternalError', message } },
  };
}

export interface CompareCliHelpResult {
  help: true;
  text: string;
}

export interface CompareCliRunResult {
  help?: false;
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

export type CompareCliResult = CompareCliHelpResult | CompareCliRunResult;

export interface CompareCliDependencies {
  compare: typeof compareDocuments;
}

const DEFAULT_DEPENDENCIES: CompareCliDependencies = {
  compare: compareDocuments,
};

export function parseCompareCliArgs(argv: string[]): ParsedCompareCliArgs {
  const positional: string[] = [];
  const options: ParsedCompareCliArgs['options'] = {
    author: 'Comparison',
    revisionGrouping: DEFAULT_COMPARE_REVISION_GROUPING,
    detectMoves: true,
    omitDate: false,
    ignoreFormatting: false,
    revisionFidelity: false,
    force: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token) continue;

    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }

    const consumeValue = (flagName: string): string => {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new CompareCliUsageError(`Missing value for ${flagName}.\n${USAGE}`);
      }
      i += 1;
      return next;
    };

    switch (token) {
      case '--author':
        options.author = consumeValue(token);
        break;
      case '--grouping': {
        const value = consumeValue(token);
        try {
          options.revisionGrouping = parseCompareRevisionGrouping(value, token);
        } catch (error) {
          throw new CompareCliUsageError(`${(error as Error).message}\n${USAGE}`);
        }
        break;
      }
      case '--no-moves':
        options.detectMoves = false;
        break;
      case '--no-date':
        options.omitDate = true;
        break;
      case '--ignore-formatting':
        options.ignoreFormatting = true;
        break;
      case '--revision-fidelity':
        options.revisionFidelity = true;
        break;
      case '--max-paragraphs': {
        const value = consumeValue(token);
        const parsed = Number(value);
        if (!/^\d+$/u.test(value) || !Number.isSafeInteger(parsed) || parsed < 1) {
          throw new CompareCliUsageError(`${token} expects a positive whole number, got ${value}.\n${USAGE}`);
        }
        options.maxParagraphs = parsed;
        break;
      }
      case '--force':
        options.force = true;
        break;
      default:
        throw new CompareCliUsageError(`Unknown option: ${token}.\n${USAGE}`);
    }
  }

  if (positional.length < 2 || positional.length > 3) {
    throw new CompareCliUsageError(`Expected <original.docx> <revised.docx> [output.docx].\n${USAGE}`);
  }

  const [originalPath, revisedPath, outputPath] = positional;
  if (!originalPath || !revisedPath) {
    throw new CompareCliUsageError(`Expected <original.docx> <revised.docx> [output.docx].\n${USAGE}`);
  }

  return {
    originalPath,
    revisedPath,
    outputPath,
    options,
  };
}

/**
 * Write through a temporary file in the target directory so a failed write
 * never leaves a partial redline. Without `force`, the temporary file is
 * hard-linked into place, which fails if the target exists, so an existing
 * file is never replaced even when another process creates it meanwhile.
 */
async function writeOutput(target: string, contents: Uint8Array, force: boolean): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, contents, { flag: 'wx' });
    if (force) {
      await rename(temporary, target);
      return;
    }
    try {
      await link(temporary, target);
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'EEXIST') {
        // A filesystem without hard links: exclusive create still refuses an
        // existing file, though a failed write may then leave it partial.
        try {
          await writeFile(target, contents, { flag: 'wx' });
          return;
        } catch (fallbackError) {
          if ((fallbackError as { code?: unknown }).code !== 'EEXIST') throw fallbackError;
        }
      }
      throw new CompareCliUsageError(
        `Output file exists: ${target}. Pass --force to overwrite it.`, 'CLI_OUTPUT_EXISTS');
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

function defaultOutputPath(revisedAbs: string): string {
  return revisedAbs.replace(/\.docx$/i, '') + '.REDLINE.docx';
}

export async function runCompareCli(
  argv = process.argv.slice(2),
  dependencies: CompareCliDependencies = DEFAULT_DEPENDENCIES,
): Promise<CompareCliResult> {
  if (argv.includes('--help') || argv.includes('-h')) {
    return { help: true, text: USAGE };
  }

  const parsed = parseCompareCliArgs(argv);

  const originalAbs = resolve(parsed.originalPath);
  const revisedAbs = resolve(parsed.revisedPath);
  const outputAbs = resolve(parsed.outputPath ?? defaultOutputPath(revisedAbs));

  const [originalBuffer, revisedBuffer] = await Promise.all([
    readFile(originalAbs),
    readFile(revisedAbs),
  ]);

  const result = await dependencies.compare(originalBuffer, revisedBuffer, {
    author: parsed.options.author,
    revisionGrouping: parsed.options.revisionGrouping,
    detectMoves: parsed.options.detectMoves,
    ...(parsed.options.omitDate ? { date: null } : {}),
    ...(parsed.options.ignoreFormatting ? { ignoreFormatting: true } : {}),
    ...(parsed.options.revisionFidelity ? { revisionFidelity: true } : {}),
    ...(parsed.options.maxParagraphs === undefined ? {} : { limits: { maxParagraphs: parsed.options.maxParagraphs } }),
    // The caller compares their own files: show them the full error.
    errorDetail: 'full',
  });

  try {
    await writeOutput(outputAbs, result.document, parsed.options.force);
  } catch (error) {
    if (error instanceof CompareCliUsageError) throw error;
    // A failed write is about the output path, not an input file: without
    // this, EACCES/EISDIR/ENOTDIR matched the unreadable-input codes.
    throw new CompareCliUsageError(
      `Cannot write the redline to ${outputAbs}: ${error instanceof Error ? error.message : String(error)}`,
      'CLI_OUTPUT_UNWRITABLE',
    );
  }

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

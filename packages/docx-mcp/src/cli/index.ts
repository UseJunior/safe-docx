import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runServeCommand } from './commands/serve.js';
import { parseCompareRevisionGrouping } from '@usejunior/docx-compare';
import { runCompareCommand, type CompareCommandArgs, type CompareCommandResult } from './commands/compare.js';
import { parseEditArgs, runEditCommand } from './commands/edit.js';
import { parseGrepArgs, runGrepCommand } from './commands/grep.js';
import { toSnakeCase } from './parse_utils.js';
import { parseToolFlags, generateToolHelp } from './flag_parser.js';
import { renderEditHelp, renderTopLevelHelp } from './help.js';
import { CliCommandFailure, runToolCommand } from './tool_runner.js';
import { acceptsCliOutputOption, extractCliOutputOption } from './output_option.js';
import { conformanceRefusalResponse } from '../tools/conformance_refusal.js';
import { COMPARE_MAX_PARAGRAPHS_ENV, compareMaxParagraphsFromEnv, documentTooLargeResponse } from '../tools/document_size_refusal.js';
import { SAFE_DOCX_TOOL_CATALOG } from '../tool_catalog.js';

export interface CliHandlers {
  serve: () => Promise<void>;
  compare: (args: CompareCommandArgs) => Promise<CompareCommandResult>;
  write: (line: string) => void;
  writeError: (line: string) => void;
}

export interface CliProgram {
  parseAsync(argv?: string[]): Promise<void>;
}

function packageVersion(): string {
  try {
    const packageJsonPath = fileURLToPath(new URL('../../package.json', import.meta.url));
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf-8')) as { version?: string };
    return packageJson.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function parseCompareArgs(args: string[]): CompareCommandArgs {
  const positional: string[] = [];
  const options: Omit<CompareCommandArgs, 'originalPath' | 'revisedPath' | 'outputPath'> = {};
  let flaggedOutputPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token) continue;

    if (!token.startsWith('-')) {
      positional.push(token);
      continue;
    }

    const consumeValue = (flagName: string): string => {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error(`Missing value for ${flagName}.`);
      }
      i += 1;
      return next;
    };

    switch (token) {
      case '-o':
      case '--output':
        if (flaggedOutputPath !== undefined) {
          throw new Error('compare output may be specified only once.');
        }
        flaggedOutputPath = consumeValue(token);
        break;
      case '--author':
        options.author = consumeValue(token);
        break;
      case '--grouping':
        options.revisionGrouping = parseCompareRevisionGrouping(consumeValue(token), token);
        break;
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
          throw new Error(`--max-paragraphs expects a positive whole number, got ${value}.`);
        }
        options.maxParagraphs = parsed;
        break;
      }
      default:
        throw new Error(`Unknown option for compare command: ${token}`);
    }
  }

  if (positional.length < 2 || positional.length > 3) {
    throw new Error('compare requires: <original> <revised> [output]');
  }

  const [originalPath, revisedPath, positionalOutputPath] = positional;
  if (!originalPath || !revisedPath) {
    throw new Error('compare requires: <original> <revised> [output]');
  }

  if (positionalOutputPath !== undefined && flaggedOutputPath !== undefined) {
    throw new Error('compare output cannot be supplied both positionally and with -o/--output.');
  }
  if (options.maxParagraphs === undefined) {
    const fromEnv = compareMaxParagraphsFromEnv();
    if (fromEnv === 'invalid') {
      throw new Error(`${COMPARE_MAX_PARAGRAPHS_ENV} must be a positive whole number, got ${JSON.stringify(process.env[COMPARE_MAX_PARAGRAPHS_ENV])}.`);
    }
    if (fromEnv !== undefined) options.maxParagraphs = fromEnv;
  }

  return {
    originalPath,
    revisedPath,
    outputPath: flaggedOutputPath ?? positionalOutputPath,
    ...options,
  };
}

export function createProgram(overrides: Partial<CliHandlers> = {}): CliProgram {
  const handlers: CliHandlers = {
    serve: runServeCommand,
    compare: runCompareCommand,
    write: (line) => {
      // eslint-disable-next-line no-console
      console.log(line);
    },
    writeError: (line) => {
      // eslint-disable-next-line no-console
      console.error(line);
    },
    ...overrides,
  };

  return {
    async parseAsync(argv = process.argv): Promise<void> {
      const args = argv.slice(2);

      if (args.length === 0) {
        await handlers.serve();
        return;
      }

      const command = args[0];
      if (!command) {
        await handlers.serve();
        return;
      }
      const rest = args.slice(1);

      if (command === '--help' || command === '-h' || command === 'help') {
        handlers.write(renderTopLevelHelp());
        return;
      }

      if (command === '--version' || command === '-v') {
        handlers.write(packageVersion());
        return;
      }

      if (command === 'serve') {
        await handlers.serve();
        return;
      }

      if (command === 'compare') {
        let parsed: CompareCommandArgs;
        try {
          parsed = parseCompareArgs(rest);
        } catch (e: unknown) {
          // A bad flag or value is a usage error: report the message alone,
          // without a stack trace (#1494).
          throw new CliCommandFailure(e instanceof Error ? e.message : String(e));
        }
        let result: CompareCommandResult;
        try {
          result = await handlers.compare(parsed);
        } catch (e: unknown) {
          // A WML Strict input is refused by the comparison library with a typed
          // error; emit it as the same structured JSON the tool commands use.
          const refusal = conformanceRefusalResponse(e) ?? documentTooLargeResponse(e, 'cli');
          if (!refusal) throw e;
          handlers.writeError(JSON.stringify(refusal, null, 2));
          throw new CliCommandFailure('compare failed');
        }
        // Warnings go to stderr so stdout stays a single JSON line for callers
        // that parse it, while a human running the CLI still sees them (#1029).
        for (const warning of result.warnings ?? []) handlers.writeError(warning);
        handlers.write(JSON.stringify(result));
        return;
      }

      // Grep command — human-friendly search output
      if (command === 'grep') {
        const grepArgs = parseGrepArgs(rest);
        await runGrepCommand(grepArgs, { write: handlers.write, writeError: handlers.writeError });
        return;
      }

      // Edit command — batched batch_edit wrapper
      if (command === 'edit') {
        if (rest.includes('--help') || rest.includes('-h')) {
          handlers.write(renderEditHelp());
          return;
        }
        const editArgs = parseEditArgs(rest);
        await runEditCommand(editArgs, { write: handlers.write, writeError: handlers.writeError });
        return;
      }

      // Generic tool dispatch — kebab-case command → snake_case tool name
      const toolName = toSnakeCase(command);
      const catalogEntry = SAFE_DOCX_TOOL_CATALOG.find((t) => t.name === toolName);
      if (catalogEntry) {
        // Mutating tools take -o/--output: without it their edit would be
        // discarded when this one-shot process exits (#1048).
        const { argv: toolArgv, ...output } = acceptsCliOutputOption(toolName)
          ? extractCliOutputOption(rest)
          : { argv: rest };
        const { args: toolArgs, help } = parseToolFlags(toolArgv, toolName);
        if (help) {
          handlers.write(generateToolHelp(toolName));
          return;
        }
        await runToolCommand(
          toolName,
          toolArgs,
          { write: handlers.write, writeError: handlers.writeError },
          output,
        );
        return;
      }

      throw new Error(`Unknown command: ${command}. Use --help to see available commands.`);
    },
  };
}

export async function runCli(argv = process.argv): Promise<void> {
  const program = createProgram();
  await program.parseAsync(argv);
}

import { errorCode, errorMessage } from '../error_utils.js';
import { err, type ToolResponse } from './types.js';

/** Code docx-compare raises when an input has more paragraphs than `limits.maxParagraphs`. */
export const DOCUMENT_TOO_LARGE = 'DOCUMENT_TOO_LARGE';

/**
 * Server environment variable that raises (or lowers) the comparison's
 * paragraph limit for `compare_documents` and `safe-docx compare`. It is the
 * operator's setting, not a tool parameter: a larger limit needs a larger
 * heap, which only whoever starts the process can grant.
 */
export const COMPARE_MAX_PARAGRAPHS_ENV = 'SAFE_DOCX_COMPARE_MAX_PARAGRAPHS';

/**
 * The paragraph limit `SAFE_DOCX_COMPARE_MAX_PARAGRAPHS` sets: undefined when
 * unset or empty (the library default applies), `'invalid'` when it is not a
 * positive whole number.
 */
export function compareMaxParagraphsFromEnv(env: NodeJS.ProcessEnv = process.env): number | undefined | 'invalid' {
  const raw = env[COMPARE_MAX_PARAGRAPHS_ENV]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  return /^\d+$/u.test(raw) && Number.isSafeInteger(value) && value > 0 ? value : 'invalid';
}

const HEAP_GUIDANCE = 'NODE_OPTIONS=--max-old-space-size=<MB> (about 0.4 MB of heap per paragraph; ' +
  'see the docx-compare README, "Document size and memory")';

/**
 * Map docx-compare's `DocumentTooLargeError` to the structured tool error
 * shape, keeping its code and sizes, with a remedy for the surface: a server
 * restart with a higher limit and heap, or the CLI's own flag. Returns `null`
 * for any other error so callers keep their existing handling.
 */
export function documentTooLargeResponse(error: unknown, surface: 'server' | 'cli'): ToolResponse | null {
  if (errorCode(error) !== DOCUMENT_TOO_LARGE) return null;
  const { paragraphs, documentParagraphs, limit } = error as {
    paragraphs?: unknown;
    documentParagraphs?: unknown;
    limit?: unknown;
  };
  const hint = surface === 'cli'
    ? `Pass --max-paragraphs <n> above the larger count and raise the heap with ${HEAP_GUIDANCE}.`
    : `Restart the server with ${COMPARE_MAX_PARAGRAPHS_ENV}=<n> above the larger count and ${HEAP_GUIDANCE}.`;
  return {
    ...err(DOCUMENT_TOO_LARGE, errorMessage(error), hint),
    ...(paragraphs === undefined ? {} : { paragraphs }),
    ...(documentParagraphs === undefined ? {} : { documentParagraphs }),
    ...(limit === undefined ? {} : { limit }),
  };
}

import path from 'node:path';
import { errorCode, errorMessage } from "../error_utils.js";
import fs from 'node:fs/promises';
import { SessionManager } from '../session/manager.js';
import { err, ok, type ToolResponse } from './types.js';
import {
  compareDocuments,
  formatUnrepresentedChangeWarnings,
  summarizeUnrepresentedChanges,
  type CompareRevisionGrouping,
  DEFAULT_COMPARE_REVISION_GROUPING,
} from '@usejunior/docx-compare';
import {
  mergeSessionResolutionMetadata,
  resolveSessionForTool,
  validateAndLoadDocxFromPath,
} from './session_resolution.js';
import { enforceWritePathPolicy, resolvesToSamePath } from './path_policy.js';
import { conformanceRefusalResponse } from './conformance_refusal.js';
import { COMPARE_MAX_PARAGRAPHS_ENV, compareMaxParagraphsFromEnv, documentTooLargeResponse } from './document_size_refusal.js';

/**
 * Re-exported from `@usejunior/docx-compare` so the tool, both compare CLIs
 * and the library share one default (#1411, #1494).
 */
export { DEFAULT_COMPARE_REVISION_GROUPING };

function expandPath(inputPath: string): string {
  return inputPath.startsWith('~') ? path.join(process.env.HOME || '', inputPath.slice(1)) : inputPath;
}

/**
 * `revision_date`: `'now'`/absent → undefined (current time), `'none'` → null
 * (no `w:date` on new revisions, #1495), an ISO 8601 date-time → that Date.
 */
function parseRevisionDate(value: unknown): Date | null | undefined | 'invalid' {
  if (value === undefined || value === 'now') return undefined;
  if (value === 'none') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return 'invalid';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? 'invalid' : parsed;
}

export async function compareDocuments_tool(
  manager: SessionManager,
  params: {
    original_file_path?: string;
    revised_file_path?: string;
    file_path?: string;
    save_to_local_path: string;
    author?: string;
    ignore_formatting?: boolean;
    compare_moves?: boolean;
    revision_grouping?: CompareRevisionGrouping;
    revision_date?: string;
  },
): Promise<ToolResponse> {
  try {
    const hasOriginal = typeof params.original_file_path === 'string' && params.original_file_path.trim().length > 0;
    const hasRevised = typeof params.revised_file_path === 'string' && params.revised_file_path.trim().length > 0;
    const hasSession = typeof params.file_path === 'string' && params.file_path.trim().length > 0;

    // Determine mode
    const twoFileMode = hasOriginal && hasRevised;
    const sessionMode = !twoFileMode && hasSession;

    if (!twoFileMode && !sessionMode) {
      return err(
        'MISSING_PARAMS',
        'Provide original_file_path + revised_file_path for two-file comparison, or file_path for session comparison.',
        'Two-file mode compares two DOCX files. Session mode compares the current session state against the original.',
      );
    }

    const author = params.author ?? 'Comparison';
    const revisionGrouping = params.revision_grouping ?? DEFAULT_COMPARE_REVISION_GROUPING;
    if (revisionGrouping !== 'readable-semantic' && revisionGrouping !== 'token-minimal') {
      return err(
        'INVALID_PARAMS',
        `Unsupported revision_grouping: ${String(revisionGrouping)}`,
        "Use 'readable-semantic' (default) or 'token-minimal'.",
      );
    }

    const revisionDate = parseRevisionDate(params.revision_date);
    if (revisionDate === 'invalid') {
      return err(
        'INVALID_PARAMS',
        `Unsupported revision_date: ${String(params.revision_date)}`,
        "Use 'now' (default), 'none' (omit w:date), or an ISO 8601 date-time such as '2026-01-15T09:30:00Z'.",
      );
    }

    let originalBuffer: Buffer;
    let revisedBuffer: Buffer;
    let sessionMetadata: Record<string, unknown> = {};
    let originalFilePath: string | undefined;
    let revisedFilePath: string | undefined;

    if (twoFileMode) {
      // Mode 1: two file paths
      const originalLoaded = await validateAndLoadDocxFromPath(manager, params.original_file_path!);
      if (!originalLoaded.ok) return originalLoaded.response;

      const revisedLoaded = await validateAndLoadDocxFromPath(manager, params.revised_file_path!);
      if (!revisedLoaded.ok) return revisedLoaded.response;

      originalBuffer = originalLoaded.content;
      revisedBuffer = revisedLoaded.content;
      originalFilePath = originalLoaded.normalizedPath;
      revisedFilePath = revisedLoaded.normalizedPath;
    } else {
      // Mode 2: session edits
      const resolved = await resolveSessionForTool(manager, params, { toolName: 'compare_documents' });
      if (!resolved.ok) return resolved.response;
      const { session, metadata } = resolved;
      sessionMetadata = metadata;

      // Lazily generate comparison baselines if not yet available.
      const baselines = await manager.ensureBaselines(session);
      originalBuffer = baselines.withBookmarks;
      const revised = await session.doc.toBuffer({ cleanBookmarks: false, cleanStoryBookmarks: true });
      revisedBuffer = revised.buffer;
      originalFilePath = manager.normalizePath(session.originalPath);
    }

    // Refuse to clobber an input document via the output path (issue #313). compare has no
    // allow_overwrite — the source files are inputs and must never be overwritten. Check before the
    // (expensive) comparison so we fail fast, and compare via realpath so a symlinked save path can't
    // mask a clobber of a source through the link.
    const savePath = expandPath(params.save_to_local_path);
    const maxParagraphs = compareMaxParagraphsFromEnv();
    if (maxParagraphs === 'invalid') {
      return err(
        'INVALID_CONFIGURATION',
        `${COMPARE_MAX_PARAGRAPHS_ENV} must be a positive whole number, got ${JSON.stringify(process.env[COMPARE_MAX_PARAGRAPHS_ENV])}.`,
        `Fix or unset ${COMPARE_MAX_PARAGRAPHS_ENV} in the server environment.`,
      );
    }
    for (const source of [originalFilePath, revisedFilePath]) {
      if (source && (await resolvesToSamePath(savePath, source))) {
        return err(
          'OVERWRITE_BLOCKED',
          `Refusing to overwrite a source document: ${source}`,
          'Choose a different save_to_local_path.',
        );
      }
    }

    // Run comparison. The comparison library writes nothing to stdout by default
    // (issue #783 / PR #785 removed the last unconditional emit; remaining debug
    // output is opt-in via DOCX_COMPARISON_DEBUG), so the stdio JSON-RPC stream
    // stays clean without suppressing the process-global console.log — which was
    // never concurrency-safe across an await (issue #809).
    const result = await compareDocuments(originalBuffer, revisedBuffer, {
      author,
      revisionFidelity: process.env.SAFE_DOCX_REVISION_FIDELITY !== '0',
      ignoreFormatting: params.ignore_formatting,
      detectMoves: params.compare_moves,
      revisionGrouping,
      ...(revisionDate === undefined ? {} : { date: revisionDate }),
      ...(maxParagraphs === undefined ? {} : { limits: { maxParagraphs } }),
      // The MCP client compares the user's own files: return the full error.
      errorDetail: 'full',
    });

    // Validate and write output
    const writePolicy = await enforceWritePathPolicy(savePath);
    if (!writePolicy.ok) return writePolicy.response;

    await fs.mkdir(path.dirname(savePath), { recursive: true });
    await fs.writeFile(savePath, new Uint8Array(result.document));

    // Pass through input differences the redline carries without revision
    // markup (a removed section's footer, an unsupported header topology).
    // Dropping them made an incomplete redline indistinguishable from a
    // complete one (#1029).
    const unrepresented = result.unrepresentedChanges ?? [];
    const unrepresentedSummary = summarizeUnrepresentedChanges(unrepresented);
    const baseMessage = twoFileMode
      ? `Redline comparing '${path.basename(originalFilePath!)}' vs '${path.basename(revisedFilePath!)}' saved to ${savePath}`
      : `Redline of session edits saved to ${savePath}`;

    const response: Record<string, unknown> = {
      mode: twoFileMode ? 'two_file' : 'session',
      original_file_path: originalFilePath,
      revised_file_path: revisedFilePath,
      saved_to: savePath,
      size_bytes: result.document.length,
      package_base: 'revised',
      author,
      revision_grouping: revisionGrouping,
      revision_date: revisionDate === undefined ? 'now' : revisionDate === null ? 'none' : revisionDate.toISOString(),
      stats: result.stats,
      ...(unrepresented.length > 0
        ? {
            unrepresented_changes: unrepresented,
            warnings: formatUnrepresentedChangeWarnings(unrepresented),
          }
        : {}),
      message: unrepresentedSummary ? `${baseMessage}. ${unrepresentedSummary}` : baseMessage,
    };

    if (sessionMode) {
      return ok(mergeSessionResolutionMetadata(response, sessionMetadata));
    }
    return ok(response);
  } catch (e: unknown) {
    if (errorCode(e) === 'REVISION_FIDELITY_VIOLATION' &&
        typeof e === 'object' && e !== null && 'failures' in e && Array.isArray(e.failures)) {
      return {
        ...err('REVISION_FIDELITY_VIOLATION', errorMessage(e),
          'Review the projection diagnostics before retrying. SAFE_DOCX_REVISION_FIDELITY=0 disables this check.'),
        diagnostics: e.failures,
      };
    }
    const refusal = conformanceRefusalResponse(e) ?? documentTooLargeResponse(e, 'server');
    if (refusal) return refusal;
    const msg = errorMessage(e);
    if (String(errorCode(e) ?? '').toUpperCase() === 'EACCES') {
      return err('PERMISSION_DENIED', `Cannot write to: ${params.save_to_local_path}`, 'Try saving to ~/Downloads/ or ~/Documents/ instead.');
    }
    return err('COMPARE_ERROR', `Comparison failed: ${msg}`);
  }
}

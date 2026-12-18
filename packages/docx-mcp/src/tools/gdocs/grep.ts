import { type GDocsSession, SessionManager } from '../../session/manager.js';
import { errorMessage } from '../../error_utils.js';
import { err, ok, type ToolResponse } from '../types.js';
import { compileSearchPattern, SEARCH_TIMEOUT_HINT, SearchTimeoutError, searchParagraphsCore } from '../grep_core.js';

export async function gdocsGrep(
  manager: SessionManager,
  session: GDocsSession,
  params: {
    patterns?: string[];
    pattern?: string;
    case_sensitive?: boolean;
    whole_word?: boolean;
    max_results?: number;
    context_chars?: number;
    dedupe_by_paragraph?: boolean;
    search_xml?: boolean;
  },
  metadata: Record<string, unknown>,
): Promise<ToolResponse> {
  try {
    if (params.search_xml) {
      return err('UNSUPPORTED_FOR_PROVIDER', 'search_xml is not supported for Google Docs.', 'Remove search_xml or use a DOCX file.');
    }

    let patterns = params.patterns ?? [];
    if (patterns.length === 0 && typeof params.pattern === 'string') {
      patterns = [params.pattern];
    }
    if (patterns.length === 0) {
      return err('MISSING_PATTERN', 'No search patterns provided.', 'Pass patterns: ["your search term"].');
    }

    const caseSensitive = params.case_sensitive ?? false;
    const wholeWord = params.whole_word ?? false;
    const maxResults = params.max_results ?? 100;
    const contextChars = params.context_chars ?? 50;
    const dedupeByParagraph = params.dedupe_by_paragraph ?? true;

    const compiled = compileSearchPattern(patterns, { caseSensitive, wholeWord });
    if (!compiled.ok) return err(compiled.code, compiled.message, compiled.hint);

    await session.doc.ensureCurrentStructure();
    const paragraphs = session.doc.getParagraphs() as Array<{ anchorId: string; anchorName: string | null; text: string }>;
    const result = searchParagraphsCore(
      paragraphs.map((p, i) => ({ id: p.anchorId || p.anchorName || `para_${i}`, text: p.text })),
      compiled.re,
      { maxResults, contextChars, dedupeByParagraph },
      null,
    );

    return ok({
      google_doc_id: session.docId,
      patterns,
      dedupe_by_paragraph: dedupeByParagraph,
      total_matches: result.totalMatches,
      paragraphs_with_matches: result.paragraphsWithMatches,
      matches: result.matches,
      matches_returned: result.matches.length,
      max_results_applied: maxResults,
      matches_truncated: result.matchesTruncated,
      ...metadata,
    });
  } catch (e: unknown) {
    if (e instanceof SearchTimeoutError) return err('SEARCH_TIMEOUT', e.message, SEARCH_TIMEOUT_HINT);
    return err('SEARCH_ERROR', `Failed to search document: ${errorMessage(e)}`, 'Check patterns are valid regex and try again.');
  }
}

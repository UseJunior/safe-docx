/**
 * Page numbers in a created table of contents (`{% toc page-numbers=true /%}`, #1781).
 *
 * `create` cannot lay out pages, so the page number each contents entry caches comes from the LibreOffice render it
 * already makes for its PDF check. The build runs in rounds: the first DOCX caches no page numbers; each render is
 * read with the PDF word check, which places every heading on the page its first word is printed on (the contents
 * page lists every heading too, but its entries are words of their own, so it never stands in for one); the next
 * DOCX caches the page numbers that render printed. The build stops when a render prints every heading on the page
 * its DOCX already caches, and fails when that has not happened after {@link TOC_PAGE_ROUNDS} rounds (a cached
 * number whose width rewraps the contents can move a heading back and forth). The final round's PDF is the one
 * published and checked word for word, contents page numbers included.
 *
 * Without a render (the default, explicit `--no-pdf`, or LibreOffice or pdftotext missing without `--require-pdf`) the DOCX is still built:
 * every PAGEREF field caches an empty result, the build warns with {@link TOC_PAGE_NUMBERS_WARNING}, and the reader
 * fills the numbers by updating fields. No field is marked dirty and `w:updateFields` is not set, so Word opens the
 * file without a prompt.
 */

import type { CreationLowering } from './lower.js';
import type { PdfWordComparison, SourceProjection } from './oracle.js';

/** The most renders a page-numbered build makes before it gives up on page numbers that keep moving. */
export const TOC_PAGE_ROUNDS = 3;

export const TOC_PAGE_NUMBERS_WARNING = 'TOC_PAGE_NUMBERS_NOT_CACHED';

/** A page-numbered table of contents built without measured page numbers: each page number is empty until fields update. */
export type TableOfContentsPagesWarning = { code: typeof TOC_PAGE_NUMBERS_WARNING; message: string; line?: number };

/**
 * The PDF check of a page-numbered table of contents: for each entry, the page its heading's first word is printed
 * on, that page's number as its section numbers it, and the number the DOCX caches. It passes when every heading
 * was found and every cached number is the printed one; the negative control changes the first cached number and
 * must fail.
 */
export type TableOfContentsPagesCheck = {
  passed: boolean;
  /** How many DOCX builds and renders it took for the cached numbers to match the render. */
  rounds: number;
  entries: Array<{ entry: string; page: number | null; printed: string | null; cached: string }>;
  negativeControlDetected: boolean;
  detail?: string;
};

/**
 * Why the word check's placement of a contents entry's heading is not evidence of its page, or undefined when it is.
 * Only a failed word check (published under `--pdf-words warn`, #1788) can misplace a heading, so only then does an
 * `uncertain` placement count.
 */
function unconfirmed(words: PdfWordComparison | undefined, entry: { uncertain?: string } | undefined): string | undefined {
  return words && !words.passed ? entry?.uncertain : undefined;
}

/** The page numbers a render printed for the entries, in entry order, or null when a heading could not be placed. */
export function measuredTableOfContentsPages(words: PdfWordComparison | undefined): string[] | null {
  const located = words?.located;
  if (!located || located.some((entry) => entry.printed === null || unconfirmed(words, entry))) return null;
  return located.map((entry) => entry.printed!);
}

/** Whether two lists of page numbers are the same, entry for entry. */
export function samePages(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined): boolean {
  return Boolean(a && b) && a!.length === b!.length && a!.every((page, index) => page === b![index]);
}

/**
 * Compare the page numbers a DOCX caches with where the render of that DOCX printed each heading.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
 * @see #1781
 */
export function tableOfContentsPagesCheck(source: SourceProjection, words: PdfWordComparison | undefined, cached: readonly string[], rounds: number): TableOfContentsPagesCheck {
  const holders = source.tableOfContentsPageNumbers?.holders ?? [];
  const located = words?.located ?? [];
  const texts = source.body.filter((entry) => entry.tableOfContents).map((entry) => entry.text.split('\t')[0]!);
  const entries = holders.map((_, index) => ({
    entry: texts[index] ?? '',
    page: located[index]?.page ?? null,
    printed: located[index]?.printed ?? null,
    cached: cached[index] ?? '',
  }));
  // A heading the failed word check placed without plain evidence is not placed at all (#1788).
  const unplaced = (index: number): string | undefined => {
    const doubt = unconfirmed(words, located[index]);
    if (doubt) return `the PDF word check failed and its placement of the heading is uncertain (${doubt})`;
    return entries[index]!.printed === null ? 'its heading was not found in the PDF' : undefined;
  };
  const mismatchesOf = (rows: typeof entries): string[] => rows.flatMap((row, index) => {
    const reason = unplaced(index);
    if (reason) return [`entry ${index + 1} ("${row.entry}"): ${reason}`];
    return row.printed !== row.cached ? [`entry ${index + 1} ("${row.entry}"): cached page ${JSON.stringify(row.cached)}, but the heading is printed on page ${row.printed} (PDF page ${row.page})`] : [];
  });
  const unplacedRows = entries.flatMap((row, index) => {
    const reason = unplaced(index);
    return reason ? [`entry ${index + 1} ("${row.entry}"): ${reason}`] : [];
  });
  const mismatches = holders.length !== cached.length ? [...unplacedRows, `${cached.length} cached page numbers for ${holders.length} entries`] : mismatchesOf(entries);
  const negativeControlDetected = entries.length > 0 && mismatchesOf([{ ...entries[0]!, cached: `${entries[0]!.cached}0` }, ...entries.slice(1)]).length > 0;
  const passed = mismatches.length === 0 && negativeControlDetected;
  return {
    passed,
    rounds,
    entries,
    negativeControlDetected,
    ...(passed ? {} : { detail: mismatches.length > 0 ? mismatches.slice(0, 3).join('; ') : 'a negative control was not detected' }),
  };
}

/** The warning of a page-numbered table of contents whose page numbers were not measured, or undefined when there is none. */
export function tableOfContentsPagesWarning(lowering: CreationLowering, reason: string): TableOfContentsPagesWarning | undefined {
  const pages = lowering.tableOfContentsPages;
  if (!pages || pages.cached !== null) return undefined;
  return {
    code: TOC_PAGE_NUMBERS_WARNING,
    message: `the table of contents has page-numbers=true, but ${reason}, so its ${pages.entries} page number${pages.entries === 1 ? ' is' : 's are'} empty until the reader updates fields (in Word: right-click the table of contents, Update Field, Update page numbers only)`,
    ...(pages.line === undefined ? {} : { line: pages.line }),
  };
}

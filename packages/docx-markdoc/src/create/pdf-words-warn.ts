/**
 * `create --pdf-words warn` (#1788): report a failed PDF word check as a warning instead of refusing the build.
 *
 * The PDF word check compares every source word with the text layer of the LibreOffice PDF. It refuses a build whose
 * PDF lost, added or moved a word (`CREATION_PDF_WORDS_MISMATCH`), and that refusal is the default. When the PDF
 * check fails falsely on a layout the check cannot yet read, or LibreOffice itself drops text the DOCX holds, the
 * only other way to publish was `--no-pdf`, which also gives up the PDF and the page numbers a page-numbered table of
 * contents caches from it. Under `--pdf-words warn` the render, the contents page numbers and their check, and every
 * other PDF check (required text included) run as before and still refuse; only the word mismatch is published, as
 * warning {@link PDF_WORDS_WARNING} on stderr, in the summary and in the certificate, with every mismatch listed.
 */

import type { PdfWordComparison } from './oracle.js';

/** `--pdf-words <mode>`: `fail` (default) refuses a PDF word mismatch; `warn` publishes and reports it. */
export const PDF_WORDS_MODES = ['fail', 'warn'] as const;
export type PdfWordsMode = (typeof PDF_WORDS_MODES)[number];

export const PDF_WORDS_WARNING = 'PDF_WORDS_MISMATCH';

/** The stderr warning of a build published under `--pdf-words warn` whose PDF word check failed. */
export type PdfWordsWarning = { code: typeof PDF_WORDS_WARNING; message: string };

/**
 * Recorded in the certificate's `pdf` verdict, and the reason for its top-level `pdfWordsVerified: false`, when a
 * failed word check was published under `--pdf-words warn`. `words` beside it holds the full comparison.
 */
export type PdfWordCheckWarningRecord = {
  mode: 'warn';
  verified: false;
  code: typeof PDF_WORDS_WARNING;
  message: string;
  note: string;
  /** Every mismatch, one line each, in the order the word comparison lists them. */
  mismatches: string[];
};

/** How many mismatches the stderr warning and the summary spell out; the certificate lists every one. */
export const LISTED_PDF_WORD_MISMATCHES = 20;

/**
 * Every mismatch of a failed word comparison, one line each: missing and extra spans (with the words before them, as
 * the failure report shows them), wrong footers and unverified table headers by page, and footnotes by number.
 */
export function pdfWordMismatches(words: PdfWordComparison): string[] {
  const span = (kind: string, { words: text, before }: { words: string; before: string }) => `${kind} "${text}"${before ? ` after "${before}"` : ' at the start'}`;
  return [
    ...(words.alignment === 'over-budget' ? ['the PDF text is too different from the source to align, so every source word is reported missing'] : []),
    ...words.missing.map((entry) => span('missing from the PDF:', entry)),
    ...words.unexplainedExtra.map((entry) => span('extra in the PDF:', entry)),
    ...words.footerMismatches.map((entry) => `page ${entry.page}: footer "${entry.found}", expected "${entry.expected}"${entry.reason ? ` (${entry.reason})` : ''}`),
    ...words.unverifiedTableHeaders.map((entry) => `page ${entry.page}: unverified table header "${entry.words}" (${entry.reason})`),
    ...words.footnoteMismatches.map((entry) => `note ${entry.note} (page ${entry.page}): ${entry.reason}${entry.words === undefined ? '' : ` "${entry.words}"`}`),
  ];
}

/**
 * The warning and certificate record for a failed word check published under `--pdf-words warn`. `message` is the
 * message `CREATION_PDF_WORDS_MISMATCH` would have refused the build with.
 */
export function pdfWordsWarning(words: PdfWordComparison, message: string): { warning: PdfWordsWarning; record: PdfWordCheckWarningRecord } {
  const mismatches = pdfWordMismatches(words);
  const listed = mismatches.slice(0, LISTED_PDF_WORD_MISMATCHES).map((line, index) => `(${index + 1}) ${line}`).join('; ');
  const more = mismatches.length > LISTED_PDF_WORD_MISMATCHES ? `; and ${mismatches.length - LISTED_PDF_WORD_MISMATCHES} more in the certificate` : '';
  const headline = message.replace(/\.$/u, '');
  return {
    warning: {
      code: PDF_WORDS_WARNING,
      message: `the PDF was published unverified (--pdf-words warn): ${headline}. Mismatches: ${listed}${more}.`,
    },
    record: {
      mode: 'warn',
      verified: false,
      code: PDF_WORDS_WARNING,
      message,
      note: 'The PDF word check failed and, under --pdf-words warn, was reported as this warning instead of refusing the build. The PDF text layer is NOT verified against the source: each mismatch below may be a word LibreOffice dropped, added or moved, or a layout the check cannot read. Every other check passed: the PDF render and its required text, and the page numbers of a page-numbered table of contents.',
      mismatches,
    },
  };
}

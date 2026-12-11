import { describe, expect } from 'vitest';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { formatCliError } from '../cli-options.js';
import { CreationValidationError } from '../errors.js';
import { lowerCreationMarkdoc } from './lower.js';
import type { CreationNotesOptions } from './notes.js';
import { parseCreationFrontmatter } from './validate.js';

const TEST_FEATURE = 'update-creation-validation-followups';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issues 1829 1830 1831 1832 creation validation follow-ups',
  severity: 'normal',
});

/** The error a source's creation checks throw, or undefined when it lowers. */
function loweringError(source: string, notes: CreationNotesOptions = {}, profile?: unknown): CreationValidationError | undefined {
  try {
    lowerCreationMarkdoc(source, profile, notes);
    return undefined;
  } catch (error) {
    if (error instanceof CreationValidationError) return error;
    throw error;
  }
}

/** Each issue as `[code, line]`. */
function codes(error: CreationValidationError | undefined): Array<[string, number | undefined]> {
  return (error?.issues ?? []).map((issue) => [issue.code, issue.line]);
}

describe('creation validation follow-ups to #1746', () => {
  test.openspec('[SDX-MDOC-ALLERR-09] notes to draft report every independent error')(
    'Scenario: every independent note-to-draft error is reported with the rest of the source',
    () => {
      const source = [
        '# Agreement',
        '',
        'Deliver within {% ntd id="term" %}30 days{% /ntd %}.',
        '',
        '{% rationale for="term" visibility="external-facing" %}Confirm the period.{% /rationale %}',
        '',
        '{% rationale for="other" visibility="external-facing" %}Names no anchor.{% /rationale %}',
        '',
        'Pay {% ntd id="fee" %}{% /ntd %} now.',
        '',
        '{% rationale for="fee" visibility="external-facing" %}About the fee.{% /rationale %}',
        '',
        '{% rationale for="term" visiblity="external-facing" %}Misspelt.{% /rationale %}',
        '',
        'Some <b>bold</b> text.',
        '',
      ].join('\n');
      const error = loweringError(source);
      // The anchor without text is found first; its rationale is not reported again as naming no anchor.
      expect(error!.code).toBe('INVALID_NTD');
      expect(codes(error)).toEqual([['ORPHAN_RATIONALE', 7], ['INVALID_NTD', 9], ['INVALID_RATIONALE', 13], ['UNSUPPORTED_HTML', 15]]);
      expect(error!.notRun).toEqual([]);
      // A rationale that fails is one error: its anchor is not reported again as having no rationale.
      const lone = loweringError('# A\n\nSee {% ntd id="a" %}this{% /ntd %}.\n\n{% rationale for="a" visibility="secret" %}Note.{% /rationale %}\n');
      expect(codes(lone)).toEqual([['INVALID_RATIONALE', 5]]);
      // A note's footnote id an author footnote already holds, and an anchor a text cross-reference shows, are both reported.
      const placed = [
        '# Agreement',
        '',
        '## Payment {% #pay %}',
        '',
        'Pay {% ntd id="fee" %}the fee{% /ntd %}.',
        '',
        '{% rationale for="fee" visibility="external-facing" %}About the fee.{% /rationale %}',
        '',
        'See {% xref to="pay" show="text" /%}. Deliver {% ntd id="term" %}soon{% /ntd %}.{% fnref id="ntd:term:1" /%}',
        '',
        '{% rationale for="term" visibility="external-facing" %}About the term.{% /rationale %}',
        '',
        '{% footnote id="ntd:term:1" %}An author note.{% /footnote %}',
        '',
      ].join('\n');
      expect(codes(loweringError(placed, { mode: 'footnotes' }))).toEqual([['DUPLICATE_FOOTNOTE_ID', 9]]);
      // A note's placement is still checked when an unrelated note fails.
      const shown = [
        '# Agreement',
        '',
        '## Payment of {% ntd id="fee" %}the fee{% /ntd %} {% #pay %}',
        '',
        '{% rationale for="fee" visibility="external-facing" %}About the fee.{% /rationale %}',
        '',
        'See {% xref to="pay" show="text" /%}.',
        '',
        '{% rationale for="missing" visibility="external-facing" %}Names no anchor.{% /rationale %}',
        '',
      ].join('\n');
      expect(codes(loweringError(shown, { mode: 'comments' }))).toEqual([['INVALID_NTD', 3], ['ORPHAN_RATIONALE', 9]]);
      // A rationale refused where it stands is not reported again as its anchor's missing rationale.
      expect(codes(loweringError('# A\n\nSee {% ntd id="a" %}this{% /ntd %} {% rationale for="a" visibility="external-facing" %}N.{% /rationale %}.\n')))
        .toEqual([['INVALID_RATIONALE', 3]]);
      // A duplicate id is reported even when its first anchor failed, and an unquoted for= still names its anchor.
      expect(codes(loweringError('# A\n\n{% ntd id="a" %}{% /ntd %}\n\n{% ntd id="a" %}two{% /ntd %}\n\n{% rationale for="a" visibility="external-facing" %}N.{% /rationale %}\n')))
        .toEqual([['INVALID_NTD', 3], ['DUPLICATE_NTD_ID', 5]]);
      expect(codes(loweringError('# A\n\n{% ntd id="123" %}one{% /ntd %}\n\n{% rationale for=123 visibility="external-facing" %}N.{% /rationale %}\n')))
        .toEqual([['INVALID_RATIONALE', 5]]);
      expect(codes(loweringError('# A\n\n{% ntd id="123" %}one{% /ntd %}\n\n{% rationale fro=123 visibility="external-facing" %}N.{% /rationale %}\n')))
        .toEqual([['INVALID_RATIONALE', 5]]);
      // A duplicate of an anchor that failed is still read, so its placement is checked too.
      const duplicatePlaced = [
        '# Agreement',
        '',
        '{% ntd id="a" %}{% /ntd %}',
        '',
        '## Pay {% ntd id="a" %}the fee{% /ntd %} {% #pay %}',
        '',
        '{% rationale for="a" visibility="external-facing" %}N.{% /rationale %}',
        '',
        'See {% xref to="pay" show="text" /%}.',
        '',
      ].join('\n');
      expect(codes(loweringError(duplicatePlaced, { mode: 'comments' }))).toEqual([['INVALID_NTD', 3], ['DUPLICATE_NTD_ID', 5], ['INVALID_NTD', 5]]);
      // A duplicate of an anchor that passed is not paired, but its placement is checked.
      expect(codes(loweringError(duplicatePlaced.replace('{% ntd id="a" %}{% /ntd %}', '{% ntd id="a" %}first{% /ntd %}'), { mode: 'comments' })))
        .toEqual([['DUPLICATE_NTD_ID', 5], ['INVALID_NTD', 5]]);
      // An anchor whose id is no string, number or boolean is one error, and does not stop the other checks.
      expect(codes(loweringError('# A\n\n{% ntd id={toString: "oops"} %}X{% /ntd %}\n\n{% rationale for="undefined" visibility="external-facing" %}N.{% /rationale %}\n\nSome <b>b</b>.\n')))
        .toEqual([['INVALID_NTD', 3], ['ORPHAN_RATIONALE', 5], ['UNSUPPORTED_HTML', 7]]);
      // An unquoted id=123 still names the anchor a for="123" rationale is for.
      expect(codes(loweringError('# A\n\n{% ntd id=123 %}one{% /ntd %}\n\n{% rationale for="123" visibility="external-facing" %}N.{% /rationale %}\n')))
        .toEqual([['INVALID_NTD', 3]]);
      // A rationale naming no anchor at all does not hide other anchors' missing rationales.
      const unnamed = loweringError('# A\n\n{% ntd id="a" %}one{% /ntd %} and {% ntd id="b" %}two{% /ntd %}.\n\n{% rationale visibility="external-facing" %}N.{% /rationale %}\n');
      expect(codes(unnamed).map(([code]) => code).filter((code) => code === 'NTD_WITHOUT_RATIONALE')).toHaveLength(2);
    },
  );

  test.openspec('[SDX-MDOC-ALLERR-10] frontmatter value errors name their line')(
    'Scenario: a frontmatter value error ends with the line of its key',
    () => {
      const source = [
        '---',
        'title: Agreement',
        'fill-ins: square',
        'date: yesterday',
        '---',
        '# Agreement',
        '',
        'Text.',
        '',
      ].join('\n');
      const error = loweringError(source);
      expect(codes(error)).toEqual([['UNSUPPORTED_CREATION_FRONTMATTER', 3], ['UNSUPPORTED_CREATION_FRONTMATTER', 4]]);
      expect(error!.message).toBe("fill-ins must be markup or brackets, got 'square'. (line 3)");
      expect(error!.details).toEqual({ line: 3 });
      expect(formatCliError(error, false).split('\n')).toEqual([
        "ERROR UNSUPPORTED_CREATION_FRONTMATTER: fill-ins must be markup or brackets, got 'square'. (line 3)",
        "ERROR UNSUPPORTED_CREATION_FRONTMATTER: date must be YYYY-MM-DD or a UTC ISO timestamp, got 'yesterday'. (line 4)",
        'NOTE CREATION_CHECKS_NOT_RUN: fill-ins could not be read, so bracket fill-ins (fill-ins: brackets) were not checked.',
      ]);
      // Blank lines after the opening --- are counted, with LF or CRLF line ends.
      expect(codes(loweringError(source.replace('---\n', '---\n\n')))[0]).toEqual(['UNSUPPORTED_CREATION_FRONTMATTER', 4]);
      expect(codes(loweringError(source.replace('---\n', '---\n\n').replace(/\n/gu, '\r\n')))[0]).toEqual(['UNSUPPORTED_CREATION_FRONTMATTER', 4]);
      // A modified before date is reported at the modified line.
      expect(() => parseCreationFrontmatter('date: 2026-02-01\nmodified: 2026-01-01')).toThrow(/^modified \(2026-01-01\) must not be earlier than date \(2026-02-01\)\. \(line 3\)$/u);
    },
  );

  test.openspec('[SDX-MDOC-ALLERR-11] a footnotes-only source reports one error')(
    'Scenario: a source holding only footnote bodies reports that it has no blocks, once',
    () => {
      const error = loweringError('{% footnote id="a" %}A note.{% /footnote %}\n\n{% footnote id="b" %}Another.{% /footnote %}\n');
      expect(codes(error)).toEqual([['EMPTY_CREATION_DOCUMENT', undefined]]);
      expect(error!.message).toMatch(/footnote/u);
      // With a body, an unreferenced footnote is still reported.
      expect(codes(loweringError('Text.\n\n{% footnote id="a" %}A note.{% /footnote %}\n'))).toEqual([['FOOTNOTE_BODY_WITHOUT_REFERENCE', 3]]);
    },
  );

  test.openspec('[SDX-MDOC-ALLERR-12] a validated source lowers the same from its cached verdict')(
    'Scenario: lowering a source again reuses its validation and gives the same result, and other options are validated afresh',
    () => {
      const source = [
        '# Agreement {% #top %}',
        '',
        'See {% xref to="top" show="text" /%}.',
        '',
        '## Fees',
        '',
        'Pay {% ntd id="fee" %}the fee{% /ntd %}.',
        '',
        '{% rationale for="fee" visibility="external-facing" %}About the fee.{% /rationale %}',
        '',
      ].join('\n');
      const first = lowerCreationMarkdoc(source, undefined, { mode: 'footnotes' });
      const again = lowerCreationMarkdoc(source, undefined, { mode: 'footnotes' });
      expect(JSON.stringify(again.projection)).toBe(JSON.stringify(first.projection));
      expect(JSON.stringify(again.spec)).toBe(JSON.stringify(first.spec));
      // The same source in comments mode puts the anchor inside the text the cross-reference shows, so it fails.
      const inHeading = source.replace('## Fees', '## Fees for {% ntd id="work" %}work{% /ntd %} {% #fees %}\n\n{% rationale for="work" visibility="external-facing" %}About the work.{% /rationale %}').replace('{% xref to="top"', '{% xref to="fees"');
      expect(() => lowerCreationMarkdoc(inHeading, undefined, { mode: 'footnotes' })).not.toThrow();
      expect(codes(loweringError(inHeading, { mode: 'comments' })).map(([code]) => code)).toEqual(['INVALID_NTD']);
      // The verdict is keyed on the resolved profile: a profile that serializes like another is still checked.
      const layout = '{% paragraph-layout align="left" indent-left="4" %}Indented.{% /paragraph-layout %}\n';
      const disguised = (marginsIn: number) => Object.defineProperty({ marginsIn }, 'toJSON', { value: () => ({}), enumerable: false });
      expect(loweringError(layout, {}, disguised(0.5))).toBeUndefined();
      expect(codes(loweringError(layout, {}, disguised(2.5))).map(([code]) => code)).toEqual(['INVALID_PARAGRAPH_LAYOUT']);
      // A failing source fails the same way each time.
      expect(codes(loweringError(inHeading, { mode: 'comments' }))).toEqual(codes(loweringError(inHeading, { mode: 'comments' })));
    },
  );
});
